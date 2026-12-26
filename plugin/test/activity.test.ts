import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appsDuring, blocks, bounds, readDays, Recorder, tally, type Category, type DayRecord, type Use } from "../backend/activity";
import type { LogItem } from "../backend/timing";
import { Host, type Window } from "./host";

let host: Host, w: Window, recorder: Recorder;
beforeEach(async () => { host = new Host(); w = host.open(); await w.run("bootstrap"); recorder = new Recorder(w.store); });
afterEach(() => { vi.useRealTimers(); host.remove(); });

const DATE = "2026-12-26", [START] = bounds(DATE);
const ms = (time: string, date = DATE) => new Date(`${date}T${time}`).getTime();
const sec = (time: string, date = DATE) => ms(time, date) / 1000;
const category = (id: string, over: Partial<Category> = {}): Category => ({ id, name: id, color: "#112233", icon: "Tag", ...over });
const code = { app: "Code", category: category("code") }, chrome = { app: "chrome", category: category("web") };
/** Looks every five seconds, like the background script. */
const until = (from: number, to: number) => { for (let at = from; at <= to; at += 5000) recorder.look(at); };
const stored = async (from = DATE, to = from) => { await recorder.flush(ms("12:00")); return readDays(w.store, from, to); };
const uses = (record: DayRecord) => record.uses.map(([a, b, app]) => [record.apps[app], a - START, b - START]);

describe("the recorder", () => {
  it("keeps who was in front, and joins what belongs together", async () => {
    await recorder.start(ms("10:00"));
    recorder.see(code, ms("10:00"));
    until(ms("10:00"), ms("10:05"));
    recorder.see(code, ms("10:05"));
    until(ms("10:05"), ms("10:10"));
    recorder.see(chrome, ms("10:10"));
    until(ms("10:10"), ms("10:11"));
    recorder.see(null, ms("10:11"));
    until(ms("10:11"), ms("10:20"));
    const { [DATE]: record } = await stored();
    expect(uses(record)).toEqual([["Code", 36000, 36600], ["chrome", 36600, 36660]]);
    expect(record.categories.map(c => c.id)).toEqual(["code", "web"]);
  });

  it("takes back the minutes before Backglance noticed that the user left", async () => {
    recorder.see(code, ms("10:00"));
    until(ms("10:00"), ms("10:02"));
    recorder.see(chrome, ms("10:02"));
    until(ms("10:02"), ms("10:08"));
    recorder.see(null, ms("10:05"));
    expect(uses((await stored())[DATE])).toEqual([["Code", 36000, 36120], ["chrome", 36120, 36300]]);
  });

  it("does not count sleep", async () => {
    recorder.see(code, ms("10:00"));
    until(ms("10:00"), ms("10:01"));
    recorder.look(ms("13:00"));
    until(ms("13:00"), ms("13:01"));
    expect(uses((await stored())[DATE])).toEqual([["Code", 36000, 36060], ["Code", 46800, 46860]]);
  });

  it("gives each day its own part of a night", async () => {
    recorder.see(code, ms("23:58", "2026-12-25"));
    until(ms("23:58", "2026-12-25"), ms("00:02"));
    // Left just before midnight, noticed after it
    recorder.see(null, ms("23:59:30", "2026-12-25"));
    const days = await stored("2026-12-25", DATE);
    expect(uses(days["2026-12-25"])).toEqual([["Code", -120, -30]]);
    expect(days[DATE].uses).toEqual([]);
  });

  it("goes on with today's record after a restart, and uses the newest name of a category", async () => {
    recorder.see(code, ms("10:00"));
    until(ms("10:00"), ms("10:01"));
    await recorder.flush(ms("10:01"));
    recorder = new Recorder(w.store);
    await recorder.start(ms("10:03"));
    recorder.see({ app: "Code", category: category("code", { name: "编程", color: "#445566" }) }, ms("10:03"));
    until(ms("10:03"), ms("10:04"));
    const { [DATE]: record } = await stored();
    expect(uses(record)).toHaveLength(2);
    expect(record.categories).toEqual([category("code", { name: "编程", color: "#445566" })]);
  });

  it("writes again what could not be written, and stays small on a restless day", async () => {
    for (let i = 0; i < 9000; i++) recorder.see(i % 2 ? code : chrome, ms("06:00") + i * 5000);
    host.before = method => { if (method === "db.execute") throw new Error("disk I/O error"); };
    await expect(recorder.flush(ms("18:30"))).rejects.toThrow();
    host.before = () => {};
    const { [DATE]: record } = await stored();
    expect(record.uses.at(-1)![1] - START).toBe(21600 + 8999 * 5);
    expect(record.uses.reduce((n, u) => n + u[1] - u[0], 0)).toBe(8999 * 5);
    expect(host.calls.filter(c => c.params.sql.startsWith("INSERT INTO activity")).at(-1)!.params.params![1]).toSatisfy((s: string) => s.length < 200_000);
  });

  it("is deleted for good", async () => {
    recorder.see(code, ms("10:00"));
    until(ms("10:00"), ms("10:01"));
    await stored();
    await w.run("clear_activity");
    expect(w.store.tables.meta.get("cleared")).toMatchObject({ at: expect.any(Number) });
    recorder.forget();
    expect(await stored()).toEqual({});
  });

  it("reads many days in parts", async () => {
    for (let i = 1; i <= 30; i++) {
      const date = `2026-11-${String(i).padStart(2, "0")}`;
      recorder.see(code, ms("10:00", date));
      recorder.see(null, ms("10:01", date));
    }
    expect(Object.keys(await stored("2026-11-01", "2026-11-30"))).toHaveLength(30);
  });
});

const record = (...rows: [app: string, category: string | null, from: string, until: string][]): DayRecord => {
  const apps = [...new Set(rows.map(r => r[0]))], ids = [...new Set(rows.map(r => r[1]).filter(c => c !== null))];
  return { apps, categories: ids.map(id => category(id)), uses: rows.map(([app, c, from, to]): Use =>
    [sec(from), sec(to), apps.indexOf(app), c === null ? -1 : ids.indexOf(c)]) };
};
const log = (taskId: string, listId: string, ...spans: [string, string][]): LogItem => ({
  id: taskId, taskId, title: taskId, listId, listName: listId, by: "timer", spans: spans.map(([a, b]) => [sec(a), sec(b)]),
});

describe("what the time went to", () => {
  const day = record(["Code", "code", "09:00", "10:00"], ["chrome", "web", "10:00", "10:30"], ["Word", "write", "10:30", "11:00"], ["Code", "code", "14:00", "15:00"]);

  it("counts every second once: the task, then the app, then the category", () => {
    const t = tally(DATE, day, [log("任务", "甲", ["09:30", "10:15"])], { "app:chrome": "乙", "category:web": "丙", "category:write": "丙" }, undefined);
    expect(t.computer).toBe(3 * 3600);
    expect(t.projects).toEqual({
      甲: { timed: 2700, linked: 0, apps: {} }, 乙: { timed: 0, linked: 900, apps: { chrome: 900 } }, 丙: { timed: 0, linked: 1800, apps: { Word: 1800 } },
    });
    expect(t.tasks).toEqual({ 任务: 2700 });
    expect(t.loose).toEqual([{ app: "Code", category: category("code"), seconds: 5400 }]);
    const all = Object.values(t.projects).reduce((n, p) => n + p.timed + p.linked, 0) + t.loose.reduce((n, l) => n + l.seconds, 0);
    expect(all).toBe(t.computer);
  });

  it("keeps time away from the computer that was recorded on a task", () => {
    const t = tally(DATE, day, [log("开会", "甲", ["12:00", "13:00"])], {}, undefined);
    expect(t.computer).toBe(3 * 3600);
    expect(t.projects.甲.timed).toBe(3600);
  });

  it("fills in from Backglance's totals what the plugin did not see", () => {
    const stats = [{ ...category("code"), seconds: 3 * 3600 }, { ...category("web"), seconds: 1810 }, { ...category("game"), seconds: 600 }];
    const t = tally(DATE, day, [], { "category:code": "甲" }, stats);
    // What only the totals know has no app
    expect(t.projects).toEqual({ 甲: { timed: 0, linked: 3 * 3600, apps: { Code: 2 * 3600, code: 3600 } } });
    expect(t.computer).toBe(3 * 3600 + 3600 + 600);
    expect(t.loose.map(l => [l.app, l.category!.id, l.seconds])).toEqual([["chrome", "web", 1800], ["Word", "write", 1800], ["", "game", 600]]);
    // A day before the plugin was installed
    expect(tally(DATE, undefined, [], { "category:code": "甲" }, stats).projects.甲.linked).toBe(3 * 3600);
  });

  it("takes only this day's part of a night's work", () => {
    const night: LogItem = { ...log("夜", "甲"), spans: [[sec("23:00", "2026-12-25"), sec("01:00")]] };
    expect(tally(DATE, undefined, [night], {}, undefined).tasks).toEqual({ 夜: 3600 });
  });

  it("copes with a very full day in little time", () => {
    const rows: Use[] = Array.from({ length: 6000 }, (_, i) => [START + i * 10, START + i * 10 + 10, i % 40, i % 12]);
    const full: DayRecord = { apps: Array.from({ length: 40 }, (_, i) => "a" + i), categories: Array.from({ length: 12 }, (_, i) => category("c" + i)), uses: rows };
    const many = Array.from({ length: 200 }, (_, i): LogItem => ({ ...log("t" + i, "甲"), spans: [[START + i * 300, START + i * 300 + 100]] }));
    const at = performance.now();
    const t = tally(DATE, full, many, {}, undefined);
    expect(performance.now() - at).toBeLessThan(200);
    expect(t.projects.甲.timed).toBe(20_000);
    expect(t.loose.reduce((n, l) => n + l.seconds, 0)).toBe(40_000);
  });
});

describe("blocks", () => {
  const shape = (r: DayRecord) => blocks(r).map(b => [b.category?.id ?? null, b.from - START, b.until - START]);

  it("draws a day in few pieces", () => {
    const day = record(["Code", "code", "09:02", "09:20"], ["chrome", "web", "09:20", "09:24"], ["Code", "code", "09:24", "10:00"], ["chrome", "web", "10:00", "10:30"], ["Word", null, "13:00", "13:10"]);
    expect(shape(day)).toEqual([["code", 32520, 36000], ["web", 36000, 37800], [null, 46800, 47400]]);
    expect(blocks(day)[0].apps).toEqual([{ name: "Code", seconds: 3240 }, { name: "chrome", seconds: 240 }]);
    expect(blocks(day)[0].seconds).toBe(3480);
  });

  it("leaves out a glance, and keeps breaks", () => {
    const day = record(["Code", "code", "09:00", "09:10"], ["Code", "code", "09:30", "09:30:30"], ["Code", "code", "10:00", "10:10"]);
    expect(shape(day)).toEqual([["code", 32400, 33000], ["code", 36000, 36600]]);
    expect(blocks({ apps: [], categories: [], uses: [] })).toEqual([]);
  });

  it("names the apps used during a record", () => {
    const day = record(["Code", "code", "09:00", "10:00"], ["chrome", "web", "10:00", "10:30"]);
    expect(appsDuring(day, [[sec("09:50"), sec("10:20")]])).toEqual([{ name: "chrome", seconds: 1200 }, { name: "Code", seconds: 600 }]);
    expect(appsDuring(undefined, [[0, 1]])).toEqual([]);
  });
});
