// Dates, repeat rules and reminder times. Ported from src-tauri/src/schedule.rs.
import mainland from "../../src/lib/mainlandSchedule.json";
import japan from "../../src/lib/japanSchedule.json";
import { fail } from "./error";

const DAY = 86_400_000;
const MINUTE = 60_000;
const INVALID = "请检查日期、时间或重复规则。";
export const pad = (n: number) => String(n).padStart(2, "0");

/** Days since 1970-01-01, for a real calendar date written as YYYY-MM-DD. */
export function day(text: string): number {
  const at = /^\d{4}-\d\d-\d\d$/.test(text) ? Date.parse(text + "T00:00:00Z") : NaN;
  if (Number.isNaN(at) || dayText(at / DAY) !== text) fail(INVALID);
  return at / DAY;
}
export const dayText = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

/** Minutes since 1970-01-01T00:00 on the wall clock, for YYYY-MM-DDTHH:MM. */
export function stamp(text: string): number {
  if (text.length !== 16 || text[10] !== "T") fail(INVALID);
  return day(text.slice(0, 10)) * 1440 + clock(text.slice(11));
}
export const stampText = (n: number) => new Date(n * MINUTE).toISOString().slice(0, 16);
function clock(text: string): number {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) fail(INVALID);
  return Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
}

export const isoNow = (now = Date.now()) => new Date(now).toISOString();
export function localStamp(now = Date.now()): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export const todayKey = (now = Date.now()) => localStamp(now).slice(0, 10);

export function relativeReminder(date: string | null, time: string | null, minutes: number): string {
  if (minutes > 525_600) fail(INVALID);
  if (!date || !time) fail("提前提醒需要先设置截止日期和时刻。");
  return stampText(stamp(`${date}T${time}`) - minutes);
}

export function validateSchedule(s: {
  planStart: string | null; planEnd: string | null; planFrom: string | null; planUntil: string | null;
  dueDate?: string | null; dueTime?: string | null; remindAt?: string | null; repeatRule?: string;
}, now = Date.now()) {
  for (const date of [s.planStart, s.planEnd, s.dueDate]) if (date) day(date);
  for (const time of [s.planFrom, s.planUntil, s.dueTime]) if (time) clock(time);
  if (s.planStart === s.planEnd && s.planUntil && (s.planFrom ?? "") >= s.planUntil) fail("结束时间需要晚于开始时间。");
  if (s.remindAt) stamp(s.remindAt);
  if (s.repeatRule) {
    if (!s.planStart && !s.dueDate && !s.remindAt) fail(INVALID);
    nextDay(day(todayKey(now)), s.repeatRule);
  }
}

/** The instant of a wall time: the first of a repeated minute, the first minute after a gap. */
export function resolveWall(wall: number, lookup: (wall: number) => number | undefined): number {
  for (let minute = 0; minute <= 1440; minute++) {
    const instant = lookup(wall + minute);
    if (instant !== undefined) return instant;
  }
  return fail(INVALID);
}
function localInstant(wall: number): number | undefined {
  const text = stampText(wall);
  // Without an offset this is local time. A minute that does not exist reads back as another one
  const instant = new Date(text + ":00").getTime();
  return localStamp(instant) === text ? instant : undefined;
}

/** Resolves the deadline first, then subtracts elapsed time across a clock change. */
export function fireTime(remindAt: string, advance: number): string {
  const lead = Math.min(525_600, Math.max(0, advance));
  return isoNow(resolveWall(stamp(remindAt) + lead, localInstant) - lead * MINUTE);
}

/** 0 is Monday. */
export const weekdayOf = (n: number) => (((n + 3) % 7) + 7) % 7;

let adjusted: Map<number, boolean> | undefined;
function mainlandWorkday(n: number): boolean {
  if (!adjusted) {
    adjusted = new Map();
    // Each entry: name, first day off, number of days off, then the weekend days worked instead
    for (const [year, periods] of Object.entries(mainland as Record<string, (string | number)[][]>)) {
      const parse = (md: string | number) => day(`${year}-${String(md).slice(0, 2)}-${String(md).slice(2)}`);
      for (const [, first, length, ...worked] of periods) {
        for (let i = 0; i < Number(length); i++) adjusted.set(parse(first) + i, false);
        for (const md of worked) adjusted.set(parse(md), true);
      }
    }
  }
  return adjusted.get(n) ?? weekdayOf(n) < 5;
}

export function nextDay(n: number, rule: string): number {
  switch (rule) {
    case "daily": return n + 1;
    case "weekly": return n + 7;
    case "weekdays": return n + ({ 4: 3, 5: 2 }[weekdayOf(n)] ?? 1);
    case "workdays-cn": do n++; while (!mainlandWorkday(n)); return n;
    case "workdays-jp": do n++; while (weekdayOf(n) >= 5 || dayText(n) in japan); return n;
  }
  const anchor = Number(/^monthly:(\d+)$/.exec(rule)?.[1]);
  if (!(anchor >= 1 && anchor <= 31)) fail(INVALID);
  const date = new Date(n * DAY);
  const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(anchor, last)) / DAY;
}

/** Days from one occurrence to the next. A late completion skips the occurrences whose alert has passed. */
export function nextInterval(anchor: number, rule: string, remindAt: string | null, now: string): number {
  let next = nextDay(anchor, rule);
  if (remindAt) {
    const alert = stamp(remindAt);
    while (alert + (next - anchor) * 1440 <= stamp(now)) next = nextDay(next, rule);
  }
  return next - anchor;
}

/** Monday of the week a day is in: equal for two days of the same ISO week. */
export const weekStart = (n: number) => n - weekdayOf(n);
