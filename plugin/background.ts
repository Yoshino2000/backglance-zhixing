// Runs as long as Backglance does: keeps the timer and the activity record going, sends reminders,
// shows the timer, reminders and plans on the island, and makes the daily backup.
import "./shim/uuid";
import { OWN, Recorder, type Category } from "./backend/activity";
import { periodicBackup } from "./backend/backups";
import { begin, ensureWorkspace, prefs, workingSince } from "./backend/commands";
import { errorText } from "./backend/error";
import { islandContent, type Ring } from "./backend/island";
import { linksOf, linksOn, ruleFor } from "./backend/links";
import { languageOf, say } from "./backend/messages";
import { Tx } from "./backend/state";
import { Store } from "./backend/store";
import {
  claimDue, collectMissed, completeTask, finishJobs, fireCues, nextFire, planBegun, rebasePending, recoverClaimed, snoozeAlert,
} from "./backend/tasks";
import { day, dayText, todayKey } from "./backend/time";
import { beatTiming, comeBack, elapsed, endIfDone, leave, running, settleTiming, toggleTiming } from "./backend/timing";
import { hindsight, openChannel, type Recent } from "./shim/host";

const LOOK = 5000;
const BEAT = 30_000;
const FLUSH = 30_000;
const BACKUP = 30 * 60_000;
/** A reminder or a plan stays on the island this long, unless it is answered. */
const RING = 3 * 60_000;
/** After a start, plans that began longer ago than this are old news. */
const LATE = 2 * 60_000;
const NO_ISLAND = 60_000;
const KEEP_DAYS = 730;

const store = new Store(hindsight.call);
const recorder = new Recorder(store);
const channel = openChannel(message => {
  if (message === "look") void wake();
  if (message === "recent?") channel.send(recent);
});
store.onCommit = () => channel.send("look");

const zone = () => new Date().getTimezoneOffset() + "|" + Intl.DateTimeFormat().resolvedOptions().timeZone;
let knownZone = "", started = false, backedUp = 0, flushed = 0, cleared = 0, shown = "", noIsland = 0;
let recording = false, away = false, early: unknown;
/** The window in front. Its title and website are compared with the user's links here. They are not stored. */
type Front = { app: string; category: Category | null; title?: string | null; host?: string | null };
let front: Front | null = null, rule: string | null = null, recent: Recent[] = [];
/** The window that waiting tasks have been asked about: once each time one comes to the front. Whoever has
 * just come from an app and wants to be reminded there means the next time. On Windows they still seem to
 * be in it, as Backglance does not see its own windows. */
let arrived: Front | null = null;
/** The user is back since the last look. Backglance may also have been closed while they were away. */
let returned = true;
/** The last look with the user present: plans that begin after it are news. */
let present = Date.now() - LATE;
let ring: { job: string; until: number } | null = null, plan: { task: string; from: string; until: number } | null = null;
let looking = false, again = false, handle: ReturnType<typeof setTimeout> | undefined;

/** Returns whether Backglance took the notification. */
async function notify(body: string, sound: boolean): Promise<boolean> {
  try {
    await hindsight.call("notifications.send", { body, sound });
    return true;
  } catch (error) {
    // The user may have allowed notifications without sound. Any other failure is not tried again
    if (!sound || !errorText(error).includes("notifications.sound")) return false;
    return notify(body, false);
  }
}

/** What asks for an answer now: a reminder first. A plan of another task waits until that is answered. */
function ringing(tx: Tx): Ring | null {
  const now = Date.now(), job = ring && now <= ring.until ? tx.get("job", ring.job) : undefined;
  if (!job) ring = null;
  const task = plan && now <= plan.until && prefs(tx).plans ? tx.get("task", plan.task) : undefined;
  // Started, finished, or planned for another time since
  if (!task || task.completedAt || task.deletedAt || task.planFrom !== plan!.from || running(tx)?.taskId === task.id) plan = null;
  if (!job) return plan && task ? { plan: task } : null;
  const same = plan?.task === job.taskId;
  if (plan && !same) plan.until = now + RING;
  return { job, start: same };
}

async function updateIsland(tx: Tx) {
  const p = prefs(tx), asked = ringing(tx);
  const next = p.island ? islandContent(tx, languageOf(tx, navigator.language), p.hideNotificationTitles, asked) : null;
  if ((next?.key ?? "") === shown || Date.now() - noIsland < NO_ISLAND) return;
  try {
    if (next) await hindsight.call("island.show", next.content);
    else await hindsight.call("island.hide");
    shown = next?.key ?? "";
  } catch (error) {
    // Not supported on this computer, or not allowed, which the user may change at any time
    if (!noIsland) console.warn("island: " + errorText(error));
    noIsland = Date.now();
  }
}

async function look() {
  const now = Date.now(), currentZone = zone();
  const first = !started, moved = currentZone !== knownZone;
  // Whoever is only passing through a window has not come to use it: it counts if it is still in front now
  const used = front && front !== arrived && !OWN.test(front.app) ? front : null, back = returned && !away;
  const happened = [...used ? ["app:" + used.app] : [], ...used?.category ? ["category:" + used.category.id] : [], ...back ? ["back"] : []];
  const work = await store.write(tx => {
    ensureWorkspace(tx);
    if (first) recoverClaimed(tx);
    if (moved) rebasePending(tx);
    endIfDone(tx, now);
    if (happened.length) fireCues(tx, happened, now);
    const reached = settleTiming(tx, now, first);
    if (now - (tx.meta("beat")?.at ?? 0) >= BEAT) beatTiming(tx, now);
    return {
      lang: languageOf(tx, navigator.language), hide: prefs(tx).hideNotificationTitles,
      reached, missed: collectMissed(tx, now), due: claimDue(tx, now), begun: away ? null : planBegun(tx, present, now),
    };
  });
  knownZone = currentZone;
  if (back) returned = false;
  if (used) arrived = used;
  if (!away) present = now;
  await record(now, first);
  started = true;

  if (work.missed) await notify(say.missed(work.lang, work.missed), false);
  if (work.due.length) {
    const results: { id: string; ok: boolean }[] = [];
    for (const job of work.due) results.push({ id: job.id, ok: await notify(work.hide ? say.hidden(work.lang) : job.title, true) });
    await store.write(tx => finishJobs(tx, results));
    ring = { job: work.due[work.due.length - 1].id, until: now + RING };
  }
  if (work.begun) plan = { task: work.begun.id, from: work.begun.planFrom!, until: now + RING };
  if (work.reached) {
    const { title, minutes, estimate } = work.reached;
    await notify(say[estimate ? "estimated" : "reached"](work.lang, work.hide ? "" : title, minutes), true);
  }
  await updateIsland(new Tx(store.tables));

  if (now - backedUp >= BACKUP) {
    backedUp = now;
    if (first) await store.clean();
    await store.execute("DELETE FROM activity WHERE date < ?", [dayText(day(todayKey(now)) - KEEP_DAYS)]);
    await periodicBackup(store);
  }
}

const ruleNow = (tx: Tx, now: number) => front && ruleFor(linksOn(linksOf(tx), todayKey(now)), front.title, front.host);
/** From `at` on, the time belongs to the window in front, and to the link it comes under. */
function follow(tx: Tx, at: number) {
  rule = ruleNow(tx, at);
  recorder.see(front && { app: front.app, category: front.category, rule }, at);
}
async function record(now: number, first: boolean) {
  const tx = new Tx(store.tables), deleted = tx.meta("cleared")?.at ?? 0, before = recording;
  if (first) await recorder.start(now);
  else if (deleted > cleared) {
    // This script may have written today's record again before it knew
    recorder.forget();
    await store.execute("DELETE FROM activity");
  }
  cleared = deleted;
  recording = prefs(tx).record;
  if (!recording) recorder.see(null, now);
  else {
    recorder.look(now);
    // Switched on just now, or the user has changed a link that this window comes under
    if (!before || ruleNow(tx, now) !== rule) follow(tx, now);
  }
  if (now - flushed < FLUSH) return;
  flushed = now;
  await recorder.flush(now);
}

function untilNext(): number {
  const tx = new Tx(store.tables), now = Date.now(), r = running(tx), fire = nextFire(tx);
  const reminder = r && r.since !== null && r.remind && !r.reminded ? (r.remind * 60 - elapsed(r, now)) * 1000 + 50 : LOOK;
  return Math.max(200, Math.min(LOOK, fire ? Date.parse(fire) - now : LOOK, reminder));
}

let lastProblem = "";
async function wake() {
  if (looking) { again = true; return; }
  looking = true;
  clearTimeout(handle);
  let delay = LOOK;
  try {
    do {
      again = false;
      await look();
    } while (again);
    if (early) {
      const event = early;
      early = undefined;
      focusChanged(event);
    }
    delay = untilNext();
    lastProblem = "";
  } catch (error) {
    // Without storage permission every look fails: say so once, and look less often
    if (errorText(error) !== lastProblem) console.warn("zhixing: " + (lastProblem = errorText(error)));
    delay = 30_000;
  } finally {
    looking = false;
    handle = setTimeout(wake, delay);
  }
}

/** Another window came to the front, or the user left. A field is null without its permission, and
 * for windows the user keeps out of Backglance. */
function focusChanged(data: unknown) {
  // Whether to record is known after the first look
  if (!started) { early = data; return; }
  const event = data as { at: string; away: boolean; app?: string | null; category?: Category | null; title?: string | null; host?: string | null };
  const at = Date.parse(event.at);
  if (!Number.isFinite(at)) return;
  const { app, category: c, title, host } = event;
  front = event.away || !app ? null
    : { app, category: c ? { id: c.id, name: c.name, color: c.color, icon: c.icon } : null, title, host };
  if (recording) follow(new Tx(store.tables), at);
  if (front && title && !OWN.test(front.app))
    recent = [{ title, host: host ?? null, app: front.app }, ...recent.filter(r => r.title !== title)].slice(0, 8);
  if (event.away === away) return;
  away = event.away;
  returned ||= !away;
  void store.write(tx => {
    if (!running(tx)) return;
    if (!event.away) comeBack(tx, at);
    else if (prefs(tx).pauseAway) leave(tx, at);
  }).then(wake, () => {});
}
hindsight.on("focus.changed", focusChanged);

hindsight.on("island.clicked", data => {
  const { button } = data as { button?: string };
  if (!button) return;
  const [action] = button.split(":", 1), id = button.slice(action.length + 1);
  if (action === "skip") plan = null;
  void (async () => {
    const began = action === "start" || action === "toggle" ? await workingSince(store) : null;
    await store.write(tx => {
      const task = tx.get("task", id), open = task && !task.completedAt && !task.deletedAt;
      if (action === "toggle") toggleTiming(tx, Date.now(), began);
      if (action === "start" && open) begin(tx, id, began);
      if (action === "later" && tx.get("job", id)) {
        if (plan?.task === tx.get("job", id)!.taskId) plan = null;
        snoozeAlert(tx, id);
      }
      if (action === "done" && open) completeTask(tx, id);
      endIfDone(tx);
    });
    await wake();
  })().catch(() => {});
});
void wake();
