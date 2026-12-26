// Where things go on a time axis. No React here, so that it can be tested.
import type { TaskRow } from "../../src/api";
import { date, days, iso, move } from "../../src/lib/dates";
import { bounds, type Block } from "../backend/activity";
import type { Span } from "../backend/state";
import { join, without, type LogItem } from "../backend/timing";

export const at = (date: string, time: string) => Math.floor(new Date(date + "T" + time).getTime() / 1000);
/** Without an end, a plan is drawn as long as the task should take, else this long. */
export const HALF = 1800;
/** Nobody plans more than this in one go. */
const MOST = 8 * 3600, QUARTER = 900;

export type Plan = { task: TaskRow; from: number; until: number };
/** Tasks planned for a time on `date`. Plans of several days, and repeating tasks, have no fixed time. */
export function plansOn(date: string, tasks: readonly TaskRow[]): Plan[] {
  return tasks.filter(t => !t.repeatRule && t.planStart === date && t.planFrom && (!t.planEnd || t.planEnd === date)).map(task => {
    const from = at(date, task.planFrom!), until = task.planUntil ? at(date, task.planUntil) : from + (task.estimate ? Math.min(MOST, task.estimate * 60) : HALF);
    return { task, from, until: Math.min(Math.max(until, from + 300), bounds(date)[1]) };
  }).sort((a, b) => a.from - b.from || b.until - a.until);
}

/** How long a task should take, in seconds: its estimate, else the hours planned for it. 0: neither is known. */
export function expected(t: TaskRow): number {
  if (t.estimate) return t.estimate * 60;
  const oneDay = !t.repeatRule && t.planStart && (!t.planEnd || t.planEnd === t.planStart);
  return oneDay && t.planFrom && t.planUntil ? at(t.planStart!, t.planUntil) - at(t.planStart!, t.planFrom) : 0;
}
/** What is left of that for today. Work on several days is spread over those that are left.
 * `spent`: all time on the task, `now`: that of today. */
export function leftToday(t: TaskRow, today: string, spent: number, now: number): number {
  const several = !t.repeatRule && t.planStart && t.planEnd && t.planStart <= today && t.planEnd > today ? days(today, t.planEnd) + 1 : 1;
  return Math.max(0, (expected(t) - (spent - now)) / several - now);
}
/** How much of a day to plan for a task that has no time yet. */
export function planLength(t: TaskRow, spent: number): number {
  const left = t.estimate ? t.estimate * 60 - spent : 0;
  return left > 0 ? Math.max(QUARTER, Math.min(MOST, Math.ceil(left / QUARTER) * QUARTER)) : 2 * HALF;
}

export const finishedOn = (t: TaskRow) => (t.completedAt ? iso(new Date(t.completedAt)) : "");
/** The day by which a task was to be done: the end of its plan, else its deadline. */
export const targetOf = (t: TaskRow) => (t.repeatRule ? "" : t.planEnd || t.planStart) || t.dueDate || "";
type Picked = Readonly<Record<string, readonly string[]>>;
/** Tasks that were to be done on a day between two dates which is over, and were not, with the last such day. */
export function undone(tasks: readonly TaskRow[], picked: Picked, first: string, last: string, today: string): { task: TaskRow; date: string }[] {
  return tasks.flatMap(task => {
    const target = targetOf(task), done = finishedOn(task);
    // Someone who works on it today, for next week, is not late
    if ((done && done <= last) || target > last || target >= today) return [];
    const date = [target, ...(picked[task.id] ?? [])].filter(d => d >= first && d <= last && d < today).sort().pop();
    return date ? [{ task, date }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date));
}
/** How a task finished between two dates came about: "" as planned, "new" without a plan, or the date it was planned for. */
export function originOf(t: TaskRow, picked: Picked, first: string, last: string): string {
  const target = targetOf(t);
  if (t.repeatRule || (target >= first && target <= last) || picked[t.id]?.some(d => d >= first)) return "";
  return target || (picked[t.id] || t.remindAt ? "" : "new");
}

export type Entry = {
  task: TaskRow; kind: "plan" | "due" | "alert" | "repeat"; col: number; span: number; lane: number;
  /** A later turn of a repeating task, which exists only once this one is done. */
  later?: boolean;
};
/** Days between `first` and `last` on which a repeating task comes up. Daily ones show only the
 * next time: they would fill every day. */
function turns(t: TaskRow, first: string, last: string): string[] {
  const next = t.dueDate;
  if (!next || next > last) return [];
  if (t.completed || !/^(weekly|monthly)/.test(t.repeatRule)) return next >= first ? [next] : [];
  const out: string[] = [];
  for (let day = first; day <= last; day = move(day, 1)) {
    if (day < next) continue;
    const at = date(day), end = new Date(at.getFullYear(), at.getMonth() + 1, 0).getDate();
    const wanted = Math.min(Number(t.repeatRule.split(":")[1]) || date(next).getDate(), end);
    if (day === next || (t.repeatRule === "weekly" ? days(next, day) % 7 === 0 : at.getDate() === wanted)) out.push(day);
  }
  return out;
}
/** A week of dates: which columns each thing covers, and on which line it goes. */
export function weekEvents(tasks: readonly TaskRow[], first: string): Entry[] {
  const entries: Entry[] = [], last = move(first, 6);
  for (const task of tasks) {
    const add = (kind: Entry["kind"], start: string, end = start, later = false) => {
      const col = Math.max(0, days(first, start)), span = Math.min(7, days(first, end) + 1) - col;
      if (span > 0) entries.push({ task, kind, col, span, lane: 0, later });
    };
    const remind = task.completed ? undefined : task.remindAt?.slice(0, 10);
    if (task.repeatRule) {
      for (const day of turns(task, first, last)) add("repeat", day, day, day !== task.dueDate);
      if (remind && remind !== task.dueDate) add("alert", remind);
      continue;
    }
    const start = task.planStart, end = task.planEnd || start, due = task.dueDate;
    const covered = (day: string) => !!start && !!end && start <= day && day <= end;
    if (start && end) add("plan", start, end);
    if (due && !covered(due)) add("due", due);
    if (remind && remind !== due && !covered(remind)) add("alert", remind);
  }
  const time = ({ task: t, kind }: Entry) => (kind === "plan" ? t.planFrom : kind === "due" ? t.dueTime : t.remindAt?.slice(11, 16)) || "99";
  const lanes: number[] = [];
  for (const e of entries.sort((a, b) => b.span - a.span || a.col - b.col || Number(a.task.completed) - Number(b.task.completed) || time(a).localeCompare(time(b)))) {
    const mask = ((1 << e.span) - 1) << e.col;
    while ((lanes[e.lane] || 0) & mask) e.lane++;
    lanes[e.lane] = (lanes[e.lane] || 0) | mask;
  }
  return entries;
}

/** Things that overlap go side by side: which column, and of how many. */
export function columns<T extends { from: number; until: number }>(items: readonly T[]): (T & { column: number; of: number })[] {
  const out: (T & { column: number; of: number })[] = [];
  let group: typeof out = [], ends: number[] = [], last = -Infinity;
  const close = () => { for (const item of group) item.of = ends.length; group = []; ends = []; };
  for (const item of [...items].sort((a, b) => a.from - b.from || b.until - a.until)) {
    if (item.from >= last) close();
    let column = ends.findIndex(end => end <= item.from);
    if (column < 0) column = ends.push(0) - 1;
    ends[column] = item.until;
    last = group.length ? Math.max(last, item.until) : item.until;
    const placed = { ...item, column, of: 1 };
    group.push(placed);
    out.push(placed);
  }
  close();
  return out;
}

/** Whole hours, from the start of the day, that show everything in `spans`. */
export function hoursFor(date: string, spans: readonly Span[], least: Span = [9, 18]): Span {
  const [start, end] = bounds(date), length = Math.round((end - start) / 3600);
  const inside = spans.map(([a, b]) => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => a < b);
  if (!inside.length) return least;
  let from = Math.floor((Math.min(...inside.map(s => s[0])) - start) / 3600);
  let until = Math.ceil((Math.max(...inside.map(s => s[1])) - start) / 3600);
  const wanted = least[1] - least[0], missing = wanted - (until - from);
  if (missing > 0) {
    until = Math.min(length, until + Math.ceil(missing / 2));
    from = Math.max(0, until - wanted);
    until = Math.max(until, from + wanted);
  }
  return [from, until];
}

/** What a day's time went to, in pieces to draw: records of tasks, and activity around them. */
export function pieces(date: string, logs: readonly LogItem[], day: readonly Block[]) {
  const [start, end] = bounds(date);
  const clip = (spans: readonly Span[]) => spans.map(([a, b]): Span => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => a < b);
  // A break of two minutes is not worth a gap
  const timed = logs.flatMap(log => join(clip(log.spans), 120).map(([from, until]) => ({ log, from, until })));
  const taken = join(timed.map(({ from, until }): Span => [from, until]));
  const rest = day.flatMap(block => without(clip([[block.from, block.until]]), taken)
    .filter(([a, b]) => b - a >= 180).map(([from, until]) => ({ block, from, until })));
  return { timed, rest };
}
