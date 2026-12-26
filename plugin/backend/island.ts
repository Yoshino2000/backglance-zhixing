// What the plugin shows on Backglance's island: the task being timed, a reminder that is due, or a
// task whose planned time begins.
//
// Whoever called island.show last holds the island, so every call takes it away from other plugins.
// What is shown here therefore changes only when something happens, never with the clock: Backglance
// counts down by itself, and without anything to count down to, the island says since when.
import { say, shortTime, type Language } from "./messages";
import type { JobRow, ListRow, TaskData, Tx } from "./state";
import { elapsed, recorded, running, total } from "./timing";

/** Width as the island counts it: 2 for a full-width character or an emoji, 1 for any other. */
const wide = /[\u1100-\u115f\u231a\u231b\u23e9-\u23f3\u2600-\u27bf\u2b1b\u2b1c\u2b50\u2b55\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{1f000}-\u{3fffd}]/u;
export function fit(text: string, max: number): string {
  const chars = Array.from(text.replace(/\p{C}+/gu, " ").trim());
  const width = (c: string) => (wide.test(c) || c.length > 1 ? 2 : 1);
  if (chars.reduce((n, c) => n + width(c), 0) <= max) return chars.join("");
  let used = 2, out = "";
  for (const c of chars) {
    if ((used += width(c)) > max) break;
    out += c;
  }
  return out.trimEnd() + "…";
}

const SMALL = 20;
const ACCENT = "#a78bfa", DUE = "#fbbf24", STILL = "#9b9ba6";
const line = (text: string, style: object = {}) => ({ type: "text", text: [{ text: fit(text, SMALL), ...style }] });
const projectName = (list: ListRow | undefined, hide: boolean) => list && !list.isInbox && !hide ? [line(list.name, { dim: true })] : [];
const colorOf = (list: ListRow | undefined) => (list && !list.isInbox ? list.color.toLowerCase() : ACCENT);
const clock = (at: number) => { const d = new Date(at); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
export type Shown = { key: string; content: object } | null;
/** `start`: the task of the reminder is also planned to begin now. */
export type Ring = { job: JobRow; start?: boolean } | { plan: TaskData };

export function islandContent(tx: Tx, lang: Language, hide: boolean, ring: Ring | null, now = Date.now()): Shown {
  if (ring) return "job" in ring ? reminder(tx, lang, hide, ring) : planned(tx, lang, hide, ring.plan);
  const r = running(tx);
  if (!r) return null;
  const spent = elapsed(r, now), going = r.since !== null;
  const task = tx.get("task", r.taskId), list = tx.get("list", task?.listId ?? r.listId);
  const color = going ? colorOf(list) : STILL;
  // Down to the reminder the user asked for, else to the end of what they expected. Of that, the ring
  // shows how much is left, with the time from before this timer
  const remind = r.remind && !r.reminded ? r.remind * 60 : 0, estimate = (task?.estimate ?? 0) * 60;
  const whole = remind || estimate, left = (remind || estimate - recorded(tx, r.taskId)) - spent, end = now + left * 1000;
  const count = left > 0 ? {
    type: "timer", color, start: new Date(end - whole * 1000).toISOString(), end: new Date(end).toISOString(),
    ...going ? {} : { pausedAt: new Date(now).toISOString() },
  } : null;
  const title = hide ? say.task(lang) : task?.title ?? r.title, project = projectName(list, hide);
  const state = going ? say.timing(lang) : r.away ? say.away(lang) : say.paused(lang), time = shortTime(lang, spent);
  return {
    key: JSON.stringify([r.uid, r.since, r.away, !going && spent, left > 0 && [remind, whole, left + spent], title, project, color, lang]),
    content: {
      closed: { left: { type: "icon", name: going ? "Clock" : "Pause", color }, right: count ?? { type: "text", text: going ? state : time } },
      open: {
        topRight: line(state, { dim: true }),
        left: [
          line(title, { bold: true }),
          ...project,
          count ?? (going ? line(say.since(lang, clock(r.since! * 1000), r.spans.length ? shortTime(lang, total(r.spans)) : ""))
            : { type: "text", text: [{ text: time, bold: true }], size: "large" }),
        ],
        right: [
          { type: "button", id: "toggle", icon: going ? "Pause" : "Play" },
          { type: "button", id: "done:" + r.taskId, icon: "Check", text: say.complete(lang) },
        ],
      },
    },
  };
}

function reminder(tx: Tx, lang: Language, hide: boolean, { job, start }: { job: JobRow; start?: boolean }): Shown {
  const time = clock(Date.parse(job.fireAt)), task = tx.get("task", job.taskId), list = task && tx.get("list", task.listId);
  return {
    key: JSON.stringify([job.id, start, lang]),
    content: {
      closed: { left: { type: "icon", name: "CalendarDays", color: DUE }, right: { type: "text", text: [{ text: time, color: DUE }] } },
      open: {
        topRight: line(say.reminder(lang) + " " + time, { dim: true }),
        left: [
          line(hide ? say.task(lang) : task?.title ?? job.title, { bold: true }),
          ...projectName(list, hide),
        ],
        right: [
          start ? { type: "button", id: "start:" + job.taskId, icon: "Play", text: say.start(lang) } : { type: "button", id: "done:" + job.taskId, icon: "Check", text: say.complete(lang) },
          { type: "button", id: "later:" + job.id, icon: "Clock", text: say.later(lang) },
        ],
      },
    },
  };
}

function planned(tx: Tx, lang: Language, hide: boolean, task: TaskData): Shown {
  const list = tx.get("list", task.listId), color = colorOf(list), short = (time: string) => time.replace(/^0/, "");
  const from = short(task.planFrom!), time = from + (task.planUntil ? "–" + short(task.planUntil) : "");
  return {
    key: JSON.stringify([task.id, time, task.title, task.listId, lang]),
    content: {
      closed: { left: { type: "icon", name: "CalendarDays", color }, right: { type: "text", text: [{ text: from, color }] } },
      open: {
        topRight: line(say.planned(lang) + " " + time, { dim: true }),
        left: [line(hide ? say.task(lang) : task.title, { bold: true }), ...projectName(list, hide)],
        right: [
          { type: "button", id: "start:" + task.id, icon: "Play", text: say.start(lang) },
          { type: "button", id: "skip", icon: "X", text: say.skip(lang) },
        ],
      },
    },
  };
}
