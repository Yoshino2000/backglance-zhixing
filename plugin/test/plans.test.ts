// Where things go in the timeline, the week and the month.
import { describe, expect, it } from "vitest";
import type { TaskRow } from "../../src/api";
import type { Block } from "../backend/activity";
import type { Span } from "../backend/state";
import type { LogItem } from "../backend/timing";
import { at, columns, expected, hoursFor, leftToday, originOf, pieces, planLength, plansOn, undone, weekEvents } from "../page/plans";

const row = (id: string, patch: Partial<TaskRow> = {}): TaskRow => ({
  id, title: id, completed: false, planStart: null, planEnd: null, planFrom: null, planUntil: null,
  dueDate: null, dueTime: null, remindAt: null, repeatRule: "", ...patch,
} as TaskRow);
const DAY = "2026-12-23", t = (time: string) => at(DAY, time);
const block = (from: string, until: string): Block => ({ from: t(from), until: t(until), category: null, seconds: t(until) - t(from), apps: [] });
const log = (id: string, ...spans: Span[]): LogItem => ({ id, taskId: id, title: id, listId: "l", listName: "", spans, by: "timer" });

describe("plans of a day", () => {
  it("are those with a time on that day alone", () => {
    const plans = plansOn(DAY, [
      row("late", { planStart: DAY, planEnd: DAY, planFrom: "23:50" }),
      row("early", { planStart: DAY, planEnd: DAY, planFrom: "09:00", planUntil: "10:30" }),
      row("no time", { planStart: DAY, planEnd: DAY }),
      row("two days", { planStart: DAY, planEnd: "2026-12-24", planFrom: "09:00" }),
      row("repeats", { planStart: DAY, planEnd: DAY, planFrom: "09:00", repeatRule: "daily" }),
      row("other day", { planStart: "2026-12-22", planEnd: "2026-12-22", planFrom: "09:00" }),
    ]);
    // Without an end it is half an hour, and nothing goes past midnight
    expect(plans.map(p => [p.task.id, p.from, p.until])).toEqual([["early", t("09:00"), t("10:30")], ["late", t("23:50"), at("2026-12-24", "00:00")]]);
  });

  it("share the width while they overlap", () => {
    const place = (...spans: [string, string][]) => columns(spans.map(([a, b]) => ({ from: t(a), until: t(b) }))).map(c => [c.column, c.of]);
    expect(place(["09:00", "11:00"], ["10:00", "12:00"], ["11:00", "12:00"], ["13:00", "14:00"])).toEqual([[0, 2], [1, 2], [0, 2], [0, 1]]);
    expect(place(["09:00", "10:00"], ["10:00", "11:00"])).toEqual([[0, 1], [0, 1]]);
    expect(place(["09:00", "12:00"], ["09:00", "10:00"], ["09:30", "10:30"])).toEqual([[0, 3], [1, 3], [2, 3]]);
  });

  it("decide which hours are shown", () => {
    expect(hoursFor(DAY, [])).toEqual([9, 18]);
    expect(hoursFor(DAY, [[t("07:40"), t("08:10")], [t("21:00"), t("22:30")]])).toEqual([7, 23]);
    const [from, until] = hoursFor(DAY, [[t("23:10"), t("23:40")]]);
    expect([from, until]).toEqual([15, 24]);
    const night = hoursFor(DAY, [[t("00:10"), t("00:40")]]);
    expect(night[0]).toBe(0);
    expect(night[1]).toBeGreaterThanOrEqual(9);
    // Only what belongs to the day counts
    expect(hoursFor(DAY, [[t("00:00") - 7200, t("01:00")], [t("23:00"), t("23:00") + 7200]])).toEqual([0, 24]);
  });
});

describe("what the time went to", () => {
  it("draws records of tasks, and activity only where there is none", () => {
    const { timed, rest } = pieces(DAY, [log("a", [t("10:00"), t("10:30")], [t("10:31"), t("11:00")], [t("11:20"), t("11:30")])], [block("09:00", "10:45"), block("11:00", "11:22"), block("12:00", "13:00")]);
    // A break of a minute does not cut a record in two
    expect(timed.map(p => [p.from, p.until])).toEqual([[t("10:00"), t("11:00")], [t("11:20"), t("11:30")]]);
    expect(rest.map(p => [p.from, p.until])).toEqual([[t("09:00"), t("10:00")], [t("11:00"), t("11:20")], [t("12:00"), t("13:00")]]);
  });
  it("shows only this day's part of a night", () => {
    const night = log("n", [t("23:30"), t("23:30") + 7200]);
    expect(pieces(DAY, [night], []).timed.map(p => [p.from, p.until])).toEqual([[t("23:30"), at("2026-12-24", "00:00")]]);
    expect(pieces("2026-12-24", [night], []).timed.map(p => [p.from, p.until])).toEqual([[at("2026-12-24", "00:00"), at("2026-12-24", "01:30")]]);
  });
});

describe("a week of dates", () => {
  const WEEK = "2026-12-21";
  const place = (...tasks: TaskRow[]) => weekEvents(tasks, WEEK).map(e => [e.task.id, e.kind, e.col, e.span, e.lane]);

  it("covers the days of a plan, and names a deadline or reminder outside it", () => {
    expect(place(
      row("long", { planStart: "2026-12-19", planEnd: "2026-12-22", dueDate: "2026-12-22" }),
      row("open", { planStart: "2026-12-26", planEnd: "2027-01-02" }),
      row("flag", { planStart: "2026-12-23", planEnd: "2026-12-23", dueDate: "2026-12-25", remindAt: "2026-12-24T09:00" }),
      row("gone", { planStart: "2026-12-10", planEnd: "2026-12-12", dueDate: "2026-12-28" }),
    )).toEqual([["long", "plan", 0, 2, 0], ["open", "plan", 5, 2, 0], ["flag", "plan", 2, 1, 0], ["flag", "alert", 3, 1, 0], ["flag", "due", 4, 1, 0]]);
  });
  it("never puts two things in the same place", () => {
    const tasks = Array.from({ length: 40 }, (_, i) => row("t" + i, { planStart: `2026-12-${String(18 + i * 7 % 11).padStart(2, "0")}`, planEnd: `2026-12-${String(18 + i * 7 % 11 + i % 4).padStart(2, "0")}` }));
    const taken = new Set<string>();
    for (const e of weekEvents(tasks, WEEK)) for (let day = e.col; day < e.col + e.span; day++) {
      const key = e.lane + "/" + day;
      expect(day).toBeLessThan(7);
      expect(taken.has(key)).toBe(false);
      taken.add(key);
    }
  });
  it("shows the next turn of a repeating task, and later ones where they are few", () => {
    const turns = (dueDate: string, repeatRule: string, first: string, more: Partial<TaskRow> = {}) =>
      weekEvents([row("r", { dueDate, repeatRule, ...more })], first).map(e => [e.kind, e.col, !!e.later]);
    expect(turns("2026-12-22", "weekly", WEEK)).toEqual([["repeat", 1, false]]);
    expect(turns("2026-12-22", "weekly", "2027-01-04")).toEqual([["repeat", 1, true]]);
    expect(turns("2026-12-22", "weekly", "2026-12-14")).toEqual([]);
    // The 31st of a shorter month is its last day
    expect(turns("2027-01-31", "monthly:31", "2027-02-22")).toEqual([["repeat", 6, true]]);
    expect(turns("2026-12-22", "daily", WEEK)).toEqual([["repeat", 1, false]]);
    expect(turns("2026-12-22", "weekly", "2026-12-28", { completed: true })).toEqual([]);
    expect(turns("2026-12-24", "daily", WEEK, { remindAt: "2026-12-23T21:00" })).toEqual([["alert", 2, false], ["repeat", 3, false]]);
  });
});

describe("how long a task should take", () => {
  const HOUR = 3600;
  it("is its estimate, else the hours planned for it", () => {
    const day = { planStart: DAY, planEnd: DAY, planFrom: "10:00", planUntil: "11:30" };
    expect(expected(row("both", { ...day, estimate: 40 }))).toBe(40 * 60);
    expect(expected(row("hours", day))).toBe(1.5 * HOUR);
    // Neither the days of a plan nor the hour of something that repeats says how long it takes
    expect(expected(row("days", { planStart: DAY, planEnd: "2026-12-25" }))).toBe(0);
    expect(expected(row("repeats", { ...day, repeatRule: "daily" }))).toBe(0);
    expect(expected(row("start", { planStart: DAY, planEnd: DAY, planFrom: "10:00" }))).toBe(0);
  });

  it("leaves for today what is not done yet, in equal parts for the days that are left", () => {
    const one = row("one", { estimate: 120 }), several = row("several", { estimate: 360, planStart: "2026-12-21", planEnd: "2026-12-25" });
    expect(leftToday(one, DAY, 0, 0)).toBe(2 * HOUR);
    expect(leftToday(one, DAY, 1.5 * HOUR, .5 * HOUR)).toBe(.5 * HOUR);
    expect(leftToday(one, DAY, 3 * HOUR, 0)).toBe(0);
    // Three days are left: today, the 24th and the 25th
    expect(leftToday(several, DAY, 0, 0)).toBe(2 * HOUR);
    expect(leftToday(several, DAY, 3 * HOUR, 0)).toBe(HOUR);
    // What was done today does not make today's part smaller for the days after it
    expect(leftToday(several, DAY, 1.5 * HOUR, 1.5 * HOUR)).toBe(.5 * HOUR);
    expect(leftToday(several, "2026-12-25", 5 * HOUR, 0)).toBe(HOUR);
    expect(leftToday(several, "2026-12-28", 5 * HOUR, 0)).toBe(HOUR);
  });

  it("is drawn at that length, and offered in quarters of an hour", () => {
    const [plan] = plansOn(DAY, [row("p", { planStart: DAY, planEnd: DAY, planFrom: "09:00", estimate: 100 })]);
    expect(plan.until - plan.from).toBe(100 * 60);
    expect(planLength(row("none"), 0)).toBe(HOUR);
    expect(planLength(row("some", { estimate: 100 }), 0)).toBe(105 * 60);
    expect(planLength(row("less", { estimate: 100 }), 90 * 60)).toBe(15 * 60);
    expect(planLength(row("over", { estimate: 100 }), 2 * HOUR)).toBe(HOUR);
    expect(planLength(row("weeks", { estimate: 6000 }), 0)).toBe(8 * HOUR);
  });
});

describe("a week looked back at", () => {
  // Monday to Sunday, seen on the Thursday
  const FIRST = "2026-12-21", LAST = "2026-12-27", TODAY = "2026-12-24";
  const done = (date: string): Partial<TaskRow> => ({ completed: true, completedAt: new Date(date + "T15:00").toISOString() });
  const missed = (rows: TaskRow[], picked = {}, today = TODAY) => undone(rows, picked, FIRST, LAST, today).map(u => [u.task.id, u.date]);

  it("names what was planned for a day that is over, and is not done", () => {
    expect(missed([
      row("plan", { planStart: "2026-12-21", planEnd: "2026-12-22" }), row("deadline", { dueDate: "2026-12-21" }),
      row("finished", { planStart: "2026-12-22", planEnd: "2026-12-22", ...done("2026-12-23") }),
      row("today", { planStart: TODAY, planEnd: TODAY }), row("tomorrow", { dueDate: "2026-12-25" }),
      row("before", { dueDate: "2026-12-18" }), row("after", { dueDate: "2026-12-29" }),
      row("no date"), row("repeats", { planStart: "2026-12-22", planEnd: "2026-12-22", repeatRule: "daily" }),
    ])).toEqual([["deadline", "2026-12-21"], ["plan", "2026-12-22"]]);
  });

  it("names what was on the list of a day and stayed there", () => {
    const rows = [row("left"), row("again", { planStart: "2026-12-22", planEnd: "2026-12-22" }), row("moved", { planStart: "2026-12-30", planEnd: "2026-12-30" }), row("done", done("2026-12-23"))];
    const picked = { left: ["2026-12-17", "2026-12-21"], again: ["2026-12-23"], moved: ["2026-12-21"], done: ["2026-12-21"] };
    // The last of its days counts, and today's list is still open
    expect(missed(rows, picked)).toEqual([["left", "2026-12-21"], ["again", "2026-12-23"]]);
    expect(missed([row("now")], { now: [TODAY] })).toEqual([]);
  });

  it("still names it when it was done in a later week", () => {
    const late = row("late", { dueDate: "2026-12-22", ...done("2026-12-29") });
    expect(missed([late], {}, "2026-12-31")).toEqual([["late", "2026-12-22"]]);
    expect(undone([late], {}, "2026-12-28", "2027-01-03", "2026-12-31")).toEqual([]);
  });

  it("tells how a finished task came about", () => {
    const origin = (patch: Partial<TaskRow>, days?: string[]) => originOf(row("t", { ...done("2026-12-23"), ...patch }), days ? { t: days } : {}, FIRST, LAST);
    expect(origin({})).toBe("new");
    expect(origin({ dueDate: "2026-12-26" })).toBe("");
    expect(origin({ planStart: "2026-12-14", planEnd: "2026-12-16" })).toBe("2026-12-16");
    expect(origin({ dueDate: "2027-01-08" })).toBe("2027-01-08");
    // The plan says more than the deadline
    expect(origin({ planStart: "2026-12-22", planEnd: "2026-12-22", dueDate: "2027-01-08" })).toBe("");
    // On a list that week: planned for it, whatever its date says
    expect(origin({}, ["2026-12-23"])).toBe("");
    expect(origin({ dueDate: "2027-01-08" }, ["2026-12-22"])).toBe("");
    expect(origin({}, ["2026-12-15"])).toBe("");
    expect(origin({ remindAt: "2026-12-23T09:00" })).toBe("");
    expect(origin({ repeatRule: "daily", dueDate: "2026-12-23" })).toBe("");
  });
});
