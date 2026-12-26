// Time spent on tasks: the running timer and the records it leaves. The timer counts up. It is
// stored, because the page disappears whenever the user looks at something else, and the background
// script keeps it going.
import { fail } from "./error";
import type { LogRow, Running, Span, Tx } from "./state";
import { isoNow } from "./time";

/** Longer than this without a look from the background script: the computer slept, or Backglance was closed. */
const GAP = 120;
/** Who comes back later than this has to continue by hand: it may be the next morning. */
const RETURN = 30 * 60;
/** A timer paused for this long is saved and ended. */
const KEEP = 2 * 3600;
/** Shorter than this is a slip of the hand. */
export const SHORTEST = 60;
/** Who forgot to press start for less than this has not lost much. */
const FORGOTTEN = 300;
const DAY = 86_400;

export const seconds = (now = Date.now()) => Math.floor(now / 1000);
export const total = (spans: readonly Span[]) => spans.reduce((n, [from, until]) => n + until - from, 0);
export const running = (tx: Tx): Running | null => tx.meta("timing")?.running ?? null;
export function elapsed(r: Running, now = Date.now()): number {
  return total(r.spans) + (r.since === null ? 0 : Math.max(0, seconds(now) - r.since));
}
const save = (tx: Tx, r: Running | null) => tx.put("meta", { id: "timing", running: r });

/** Sorted, with those that touch or overlap joined. */
export function join(spans: readonly Span[], gap = 0): Span[] {
  const out: Span[] = [];
  for (const [from, until] of spans.filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + gap) last[1] = Math.max(last[1], until);
    else out.push([from, until]);
  }
  return out;
}
/** What is left of `spans` without `taken`. Both are sorted and do not overlap. */
export function without(spans: readonly Span[], taken: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (let [from, until] of spans) {
    for (const [a, b] of taken) {
      if (b <= from) continue;
      if (a >= until) break;
      if (a > from) out.push([from, a]);
      from = b;
    }
    if (from < until) out.push([from, until]);
  }
  return out;
}
const taken = (tx: Tx) => join(tx.all("log").flatMap(log => log.spans));
/** Time on a task in its records, without the running timer. */
export const recorded = (tx: Tx, taskId: string) => tx.all("log").reduce((n, log) => (log.taskId === taskId ? n + total(log.spans) : n), 0);

// ---------------------------------------------------------------- the timer

function taskFor(tx: Tx, taskId: string) {
  const task = tx.get("task", taskId);
  return task && !task.deletedAt ? task : fail("任务不存在或已被删除，请刷新后重试。");
}

/** Starts a task, or goes on with it. Another task that is running ends and is saved. `began`: since
 * when the user has been doing what they are doing now, in case they forgot to press start. */
export function startTiming(tx: Tx, taskId: string, now = Date.now(), began: number | null = null) {
  const task = taskFor(tx, taskId);
  if (task.completedAt) fail("任务已完成，重新打开后才能计时。");
  const r = running(tx);
  if (r?.taskId === taskId) return resume(tx, seconds(now), began);
  if (r) stopTiming(tx, now);
  save(tx, {
    uid: crypto.randomUUID(), taskId, title: task.title, listId: task.listId,
    spans: [], since: seconds(now), pausedAt: 0, away: false, remind: 0, reminded: false, earlier: missed(tx, began, seconds(now)),
  });
}
/** The time up to now that was not recorded, as far as it is worth asking about. */
function missed(tx: Tx, began: number | null, now: number): Span | null {
  const free = began === null ? [] : without([[began, now]], taken(tx)), last = free[free.length - 1];
  return last?.[1] === now && now - last[0] >= FORGOTTEN ? last : null;
}
/** Counts what went on before the user pressed start. */
export function countEarlier(tx: Tx) {
  const r = running(tx);
  if (r?.earlier) save(tx, { ...r, spans: join([...r.spans, ...without([r.earlier], taken(tx))]), earlier: null });
}
function pause(tx: Tx, at: number, away: boolean) {
  const r = running(tx);
  if (!r || r.since === null) return;
  const until = Math.max(r.since, at);
  save(tx, { ...r, spans: until > r.since ? [...r.spans, [r.since, until]] : r.spans, since: null, pausedAt: until, away });
}
function resume(tx: Tx, at: number, began: number | null = null) {
  const r = running(tx);
  if (!r || r.since !== null) return;
  const since = Math.max(at, r.pausedAt);
  save(tx, { ...r, since, away: false, earlier: missed(tx, began && Math.max(began, r.pausedAt), since) });
}
export function toggleTiming(tx: Tx, now = Date.now(), began: number | null = null) {
  if (running(tx)?.since === null) resume(tx, seconds(now), began);
  else pause(tx, seconds(now), false);
}
export function remindAfter(tx: Tx, minutes: number) {
  const r = running(tx);
  if (!r) return;
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 600) fail("请输入 1 至 600 的整数。");
  save(tx, { ...r, remind: minutes, reminded: false });
}
/** Ends the timer. Returns the seconds saved: 0 when it was too short to keep. */
export function stopTiming(tx: Tx, now = Date.now()): number {
  const r = running(tx);
  if (!r) return 0;
  save(tx, null);
  const end = seconds(now);
  const spans = without(join(r.since === null ? r.spans : [...r.spans, [r.since, Math.max(r.since, end)]], 2), taken(tx));
  const kept = total(spans);
  if (kept < SHORTEST) return 0;
  const task = tx.get("task", r.taskId);
  tx.put("log", { id: r.uid, taskId: r.taskId, title: task?.title ?? r.title, listId: task?.listId ?? r.listId, spans, by: "timer" });
  return kept;
}
/** A task that is finished or deleted takes no more time. Run after every change. */
export function endIfDone(tx: Tx, now = Date.now()) {
  const r = running(tx);
  if (!r) return;
  const task = tx.get("task", r.taskId);
  if (!task || task.completedAt || task.deletedAt) stopTiming(tx, now);
}

/** Backglance says since when the user is away. That is the last input, minutes before now. */
export const leave = (tx: Tx, at: number) => pause(tx, seconds(at), true);
export function comeBack(tx: Tx, at: number) {
  const r = running(tx);
  if (!r || r.since !== null || !r.away) return;
  if (seconds(at) - r.pausedAt <= RETURN) resume(tx, seconds(at));
  else save(tx, { ...r, away: false });
}

/** `estimate`: these minutes are all that the user thought the task would take. */
export type Reached = { title: string; minutes: number; estimate: boolean } | null;
/** Looks after the timer every few seconds. `first`: the background script has just started. */
export function settleTiming(tx: Tx, now = Date.now(), first = false): Reached {
  const r = running(tx);
  if (!r) return null;
  if (r.since === null) {
    if (seconds(now) - r.pausedAt > KEEP) stopTiming(tx, now);
    return null;
  }
  const beat = seconds(Math.min(now, Math.max(tx.meta("beat")?.at ?? 0, r.since * 1000)));
  if (seconds(now) - beat > GAP) {
    // After sleep, Backglance reports the user again and the timer goes on. After a restart it does not
    pause(tx, beat, !first);
    return null;
  }
  if (!r.remind || r.reminded || elapsed(r, now) < r.remind * 60) return null;
  save(tx, { ...r, reminded: true });
  const task = tx.get("task", r.taskId), estimate = task?.estimate ?? 0, whole = recorded(tx, r.taskId) + r.remind * 60;
  const all = estimate > 0 && whole >= estimate * 60 && whole < estimate * 60 + 60;
  return { title: task?.title ?? r.title, minutes: all ? estimate : r.remind, estimate: all };
}
export function beatTiming(tx: Tx, now = Date.now()) {
  if (running(tx)?.since != null) tx.put("meta", { id: "beat", at: now });
}

// ---------------------------------------------------------------- records

export type LogItem = LogRow & { listName: string };

/** Records with time between two moments, under the name and in the project their task has now. */
export function logsBetween(tx: Tx, from: number, until: number): LogItem[] {
  return tx.all("log").filter(log => log.spans.some(([a, b]) => a < until && b > from))
    .sort((a, b) => a.spans[0][0] - b.spans[0][0])
    .map(log => {
      const task = tx.get("task", log.taskId), listId = task?.listId ?? log.listId;
      return { ...log, title: task?.title ?? log.title, listId, listName: tx.get("list", listId)?.name ?? "" };
    });
}
export function timeByTask(tx: Tx): Record<string, number> {
  const times: Record<string, number> = {};
  for (const log of tx.all("log")) times[log.taskId] = (times[log.taskId] ?? 0) + total(log.spans);
  return times;
}

/** Records time by hand. Time that already belongs to a task stays there. */
export function addLog(tx: Tx, taskId: string, from: number, until: number, now = Date.now()): LogRow {
  const task = taskFor(tx, taskId);
  if (!Number.isInteger(from) || !Number.isInteger(until) || until <= from || until - from > DAY || until > seconds(now) + 60)
    fail("请检查起止时间。");
  const spans = without([[from, until]], taken(tx));
  if (total(spans) < SHORTEST) fail("这段时间已经记到其他任务了。");
  const log: LogRow = { id: crypto.randomUUID(), taskId, title: task.title, listId: task.listId, spans, by: "hand" };
  tx.put("log", log);
  return log;
}
export function moveLog(tx: Tx, id: string, taskId: string): LogRow {
  const log = tx.get("log", id) ?? fail("计时记录已变化，请刷新后重试。"), task = taskFor(tx, taskId);
  const moved: LogRow = { ...log, taskId, title: task.title, listId: task.listId };
  tx.put("log", moved);
  return moved;
}
export const removeLog = (tx: Tx, id: string) => tx.del("log", id);
export function restoreLog(tx: Tx, log: LogRow) {
  if (tx.get("log", log.id)) return;
  taskFor(tx, log.taskId);
  const spans = without(join(log.spans), taken(tx));
  // Other work was recorded there in the meantime
  if (!spans.length) fail("这段时间已经记到其他任务了。");
  tx.put("log", { id: log.id, taskId: log.taskId, title: log.title, listId: log.listId, by: log.by, spans });
}

/** Marks a task created for past work as finished when that work ended. */
export function finishedAt(tx: Tx, taskId: string, at: number) {
  const task = taskFor(tx, taskId);
  tx.put("task", { ...task, progress: 100, progressBefore: 0, completedAt: isoNow(at * 1000) });
}
