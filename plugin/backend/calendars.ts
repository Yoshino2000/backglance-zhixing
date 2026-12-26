// Custom calendars. Ported from calendars.rs. Each event is its own row: the whole set can be far
// larger than one value may be in the plugin's database.
import type { UserCalendar } from "../../src/lib/userCalendars";
import { fail } from "./error";
import type { EventRow, Tx } from "./state";
import { day } from "./time";

const INVALID = "自定义日历数据无效，请检查日期、颜色和标识。";
const KINDS = ["holiday", "work", "anniversary", "event"];
const REPEATS = ["none", "yearly", "lunar"];
const ID = /^(?!0{8}-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkName(name: unknown, limit: number) {
  if (typeof name !== "string" || !name.trim() || Array.from(name).length > limit || /\p{Cc}/u.test(name))
    fail("日历名称需为 1–60 个字符，日程名称需为 1–120 个字符。");
}
function checkDate(date: unknown, repeat: string) {
  if (typeof date !== "string" || date < "1000-01-01" || date > "9999-12-31") return fail(INVALID);
  try { day(date); } catch { fail(INVALID); }
  if (repeat === "lunar" && (date < "1901-02-19" || date > "2101-01-28")) fail(INVALID);
}
export function checkCalendars(calendars: UserCalendar[]) {
  if (calendars.length > 64 || calendars.reduce((n, c) => n + c.events.length, 0) > 10_000)
    fail("自定义日历最多 64 个，日程合计最多 10000 条。");
  const ids = new Set<string>();
  for (const c of calendars) {
    checkName(c.name, 60);
    if (!ID.test(c.id) || ids.has(c.id) || !/^#[0-9a-f]{6}$/i.test(c.color) || typeof c.visible !== "boolean") fail(INVALID);
    ids.add(c.id);
    const events = new Set<string>();
    for (const e of c.events) {
      checkName(e.name, 120);
      if (!ID.test(e.id) || events.has(e.id) || !KINDS.includes(e.kind) || !REPEATS.includes(e.repeat)) fail(INVALID);
      checkDate(e.date, e.repeat);
      events.add(e.id);
    }
  }
}

export function getCalendars(tx: Tx): UserCalendar[] {
  const events = new Map<string, EventRow[]>();
  for (const e of tx.all("event")) {
    const group = events.get(e.calendarId);
    if (group) group.push(e);
    else events.set(e.calendarId, [e]);
  }
  return tx.all("calendar").sort((a, b) => a.order - b.order).map(({ id, name, color, visible }) => ({
    id, name, color, visible,
    events: (events.get(id) ?? []).sort((a, b) => a.order - b.order)
      .map(e => ({ id: e.eventId, date: e.date, name: e.name, kind: e.kind, repeat: e.repeat }) as UserCalendar["events"][number]),
  }));
}

/** Keeps the position of rows that are still in order, so that one new event writes one row. */
function positions<T>(items: T[], known: (item: T) => number | undefined): number[] {
  let last = -1;
  return items.map(item => (last = Math.max(last + 1, known(item) ?? 0)));
}
export function saveCalendars(tx: Tx, calendars: UserCalendar[]) {
  checkCalendars(calendars);
  const calendarIds = new Set(calendars.map(c => c.id)), eventIds = new Set<string>();
  const order = positions(calendars, c => tx.get("calendar", c.id)?.order);
  calendars.forEach((c, i) => {
    tx.put("calendar", { id: c.id, name: c.name, color: c.color, visible: c.visible, order: order[i] });
    const key = (eventId: string) => c.id + "/" + eventId;
    const places = positions(c.events, e => tx.get("event", key(e.id))?.order);
    c.events.forEach((e, n) => {
      eventIds.add(key(e.id));
      tx.put("event", {
        id: key(e.id), calendarId: c.id, eventId: e.id, order: places[n], date: e.date, name: e.name, kind: e.kind, repeat: e.repeat,
      });
    });
  });
  for (const c of tx.all("calendar")) if (!calendarIds.has(c.id)) tx.del("calendar", c.id);
  for (const e of tx.all("event")) if (!eventIds.has(e.id)) tx.del("event", e.id);
}
