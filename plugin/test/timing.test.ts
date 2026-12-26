import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskDetail } from "../../src/api";
import type { Days, TimingState } from "../backend/commands";
import { fit, islandContent, type Ring } from "../backend/island";
import { say, shortTime } from "../backend/messages";
import { Tx, type LogRow, type Span } from "../backend/state";
import { claimDue, finishJobs, fireCues, planBegun } from "../backend/tasks";
import { beatTiming, comeBack, elapsed, join, leave, seconds, settleTiming, total, without } from "../backend/timing";
import { Host, type Window } from "./host";

let host: Host, w: Window, now: number;
const START = new Date("2026-12-26T10:00:00").getTime(), T = START / 1000;
beforeEach(() => {
  host = new Host(); w = host.open(); now = START;
  vi.useFakeTimers({ now, toFake: ["Date"] });
});
afterEach(() => { vi.useRealTimers(); host.remove(); });

const task = async (title = "写报告", patch?: object) => (await w.run<TaskDetail>("create_task", { title, patch })).id;
const state = () => w.run<TimingState>("timing_state");
const logs = (taskId: string) => w.run<LogRow[]>("task_logs", { taskId });
const pass = (s: number) => vi.setSystemTime((now += s * 1000));
/** What the background script does every few seconds. */
const look = (first = false) => w.store.write(tx => {
  const reached = settleTiming(tx, Date.now(), first);
  beatTiming(tx);
  return reached;
});
const watch = async (s: number) => {
  for (let i = 0; i < s; i += 30) { pass(Math.min(30, s - i)); const reached = await look(); if (reached) return reached; }
  return null;
};

describe("spans", () => {
  it("joins and subtracts", () => {
    expect(join([[5, 9], [1, 3], [2, 4], [4, 4]])).toEqual([[1, 4], [5, 9]]);
    expect(join([[1, 3], [5, 9]], 2)).toEqual([[1, 9]]);
    expect(without([[0, 10], [20, 30]], [[2, 4], [8, 22], [29, 40]])).toEqual([[0, 2], [4, 8], [22, 29]]);
    expect(without([[0, 10]], [[0, 10]])).toEqual([]);
    expect(without([[0, 10]], [])).toEqual([[0, 10]]);
    expect(total([[0, 10], [20, 25]])).toBe(15);
  });
});

describe("the timer", () => {
  it("counts up and leaves a record of what was done", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    expect((await w.run<TaskDetail>("get_task", { taskId: id })).inToday).toBe(true);
    await watch(600);
    await w.run("timing_toggle");
    pass(300);
    await w.run("timing_toggle");
    await watch(120);
    expect(elapsed((await state()).running!)).toBe(720);
    expect(await w.run("timing_stop")).toBe(720);
    expect(await state()).toMatchObject({ running: null, times: { [id]: 720 } });
    expect(await logs(id)).toMatchObject([{ by: "timer", title: "写报告", spans: [[T, T + 600], [T + 900, T + 1020]] }]);
  });

  it("does not keep a slip of the hand", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    pass(40);
    expect(await w.run("timing_stop")).toBe(0);
    expect(await logs(id)).toEqual([]);
  });

  it("saves the running task when another one starts", async () => {
    const [a, b] = [await task("甲"), await task("乙")];
    await w.run("timing_start", { taskId: a });
    await watch(120);
    await w.run("timing_start", { taskId: b });
    expect(await state()).toMatchObject({ running: { taskId: b }, times: { [a]: 120 } });
    // Starting the same one again goes on with it
    await watch(60);
    await w.run("timing_toggle");
    await w.run("timing_start", { taskId: b });
    expect((await state()).running).toMatchObject({ taskId: b, since: T + 180, spans: [[T + 120, T + 180]] });
  });

  it("ends with its task", async () => {
    for (const command of ["complete_task", "delete_task"]) {
      const id = await task(command);
      await w.run("timing_start", { taskId: id });
      await watch(90);
      w.events.length = 0;
      await w.run(command, { taskId: id });
      expect(w.events).toContain("timing-changed");
      expect((await state()).running).toBeNull();
      expect(total((await logs(id))[0].spans)).toBe(90);
    }
    const id = await task("步骤");
    const { steps: [step] } = await w.run<TaskDetail>("add_step", { taskId: id, title: "唯一一步" });
    await w.run("timing_start", { taskId: id });
    await watch(60);
    await w.run("toggle_step", { stepId: step.id });
    expect((await state()).running).toBeNull();
    await expect(w.run("timing_start", { taskId: id })).rejects.toThrow("任务已完成");
  });

  it("stops at the last input when the user leaves, and goes on when they are back", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await watch(600);
    // Backglance noticed after three minutes
    await w.store.write(tx => leave(tx, now - 180_000));
    expect((await state()).running).toMatchObject({ since: null, away: true, spans: [[T, T + 420]] });
    pass(600);
    await w.store.write(tx => comeBack(tx, now));
    expect((await state()).running).toMatchObject({ since: T + 1200, away: false });
    await watch(60);
    expect(elapsed((await state()).running!)).toBe(480);
  });

  it("does not go on by itself after a long absence, nor after a pause by hand", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await watch(120);
    await w.store.write(tx => leave(tx, now));
    pass(45 * 60);
    await w.store.write(tx => comeBack(tx, now));
    expect((await state()).running).toMatchObject({ since: null, away: false });
    await w.run("timing_toggle");
    await watch(60);
    await w.run("timing_toggle");
    pass(60);
    await w.store.write(tx => comeBack(tx, now));
    expect((await state()).running).toMatchObject({ since: null });
    // Forgotten: saved after two hours
    pass(3 * 3600);
    await look();
    expect(await state()).toMatchObject({ running: null, times: { [id]: 180 } });
  });

  it("does not count sleep, or the time Backglance was closed", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await watch(300);
    pass(1200);
    await look();
    expect((await state()).running).toMatchObject({ since: null, away: true, spans: [[T, T + 300]] });
    await w.store.write(tx => comeBack(tx, now));
    await watch(60);
    pass(1200);
    await look(true);
    expect((await state()).running).toMatchObject({ since: null, away: false });
    expect(elapsed((await state()).running!)).toBe(360);
    // Restarted within seconds, for an update
    await w.run("timing_toggle");
    await watch(60);
    pass(20);
    await look(true);
    expect((await state()).running!.since).not.toBeNull();
  });

  it("tells once after the time the user asked for", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await w.run("timing_remind", { minutes: 5 });
    expect(await watch(299)).toBeNull();
    expect(await watch(30)).toEqual({ title: "写报告", minutes: 5, estimate: false });
    expect(await watch(600)).toBeNull();
    await expect(w.run("timing_remind", { minutes: 601 })).rejects.toThrow();
    await w.run("timing_remind", { minutes: 0 });
    expect(await watch(600)).toBeNull();
  });

  it("goes on in the page when the background script has stopped", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await w.run("timing_remind", { minutes: 1 });
    pass(61);
    await w.run("timing_tick");
    await w.run("timing_tick");
    expect(w.notices).toEqual([{ body: "「写报告」这次已计时 1 分钟。", sound: true }]);
  });

  it("keeps the name of the task to itself when asked", async () => {
    const id = await task();
    await w.run("set_hide_notification_titles", { hide: true });
    await w.run("timing_start", { taskId: id });
    await w.run("timing_remind", { minutes: 1 });
    pass(61);
    await w.run("timing_tick");
    expect(w.notices).toEqual([{ body: "这次已计时 1 分钟。", sound: true }]);
  });
});

describe("records by hand", () => {
  it("adds, moves, removes and brings back", async () => {
    const [a, b] = [await task("甲"), await task("乙")];
    pass(7200);
    const first = await w.run<LogRow>("log_add", { taskId: a, from: T + 600, until: T + 1200 });
    // Time counts once: the second record gets what is left
    const second = await w.run<LogRow>("log_add", { taskId: b, from: T, until: T + 1800 });
    expect(second.spans).toEqual([[T, T + 600], [T + 1200, T + 1800]]);
    await expect(w.run("log_add", { taskId: b, from: T, until: T + 1200 })).rejects.toThrow("已经记到其他任务");
    for (const [from, until] of [[T + 60, T], [T, T + 90_000], [T + 7200, T + 9000], [T + 0.5, T + 90]])
      await expect(w.run("log_add", { taskId: b, from, until })).rejects.toThrow("请检查起止时间");
    expect(await w.run("log_move", { id: first.id, taskId: b })).toEqual({ ...first, taskId: b, title: "乙" });
    expect((await state()).times).toEqual({ [b]: 1800 });
    await w.run("log_remove", { id: second.id });
    expect((await state()).times).toEqual({ [b]: 600 });
    await w.run("log_restore", { log: second });
    expect((await state()).times).toEqual({ [b]: 1800 });
    // Where other work was recorded in the meantime, it stays deleted. An empty record would make later backups useless
    await w.run("log_remove", { id: second.id });
    await w.run("log_add", { taskId: a, from: T, until: T + 1800 });
    await expect(w.run("log_restore", { log: second })).rejects.toThrow("已经记到其他任务");
    expect((await state()).times).toEqual({ [a]: 1200, [b]: 600 });
  });

  it("records unplanned work as a finished task on the day it was done", async () => {
    pass(3600);
    const log = await w.run<LogRow>("log_new", { title: "帮同事看问题", from: T - 86_400, until: T - 86_400 + 900 });
    const done = await w.run<TaskDetail>("get_task", { taskId: log.taskId });
    expect(done).toMatchObject({ completed: true, progress: 100, inToday: false });
    const row = w.store.tables.task.get(log.taskId)!;
    expect(row.completedAt).toBe(new Date((T - 86_400 + 900) * 1000).toISOString());
  });

  it("takes the timer's record around time added by hand", async () => {
    const [a, b] = [await task("甲"), await task("乙")];
    await w.run("timing_start", { taskId: a });
    await watch(900);
    await w.run("log_add", { taskId: b, from: T + 300, until: T + 600 });
    await w.run("timing_stop");
    expect((await state()).times).toEqual({ [a]: 600, [b]: 300 });
  });

  it("follows a task to its new name and project, and goes when the trash is emptied", async () => {
    const list = await w.run<{ id: string }>("create_list", { name: "论文" });
    const id = await task("旧名");
    pass(3600);
    await w.run("log_add", { taskId: id, from: T, until: T + 600 });
    await w.run("patch_task", { taskId: id, patch: { title: "新名", listId: list.id } });
    const days = () => w.run<Days>("days", { from: "2026-12-26", until: "2026-12-26" });
    expect((await days()).logs).toMatchObject([{ title: "新名", listName: "论文" }]);
    await w.run("set_link", { source: "app:Code", listId: list.id });
    expect((await days()).links).toEqual({ "app:Code": [{ listId: list.id, from: null, until: null }] });
    await w.run("remove_list", { listId: list.id, trash: true, expected: 1 });
    expect((await days()).links).toEqual({});
    const preview = await w.run<{ token: string; logs: number }>("trash_preview");
    expect(preview).toMatchObject({ tasks: 1, projects: 1, logs: 1 });
    await w.run("empty_trash", { token: preview.token });
    expect((await days()).logs).toEqual([]);
    expect(w.store.tables.link.size).toBe(0);
    expect(await w.run("list_backups")).toHaveLength(1);
  });

});

describe("what the user forgot, and what they expected", () => {
  /** The background script's record of today, as the page finds it. */
  const active = (...uses: [app: string, from: number, until: number][]) => {
    const apps = [...new Set(uses.map(u => u[0]))];
    return w.store.execute("INSERT INTO activity(date, data) VALUES ('2026-12-26', ?) ON CONFLICT(date) DO UPDATE SET data = excluded.data",
      [JSON.stringify({ at: T, apps, categories: [], uses: uses.map(([app, from, until]) => [from, until, apps.indexOf(app), -1]) })]);
  };

  it("offers to count from when the work began", async () => {
    const id = await task();
    await active(["chrome", -3600, 0], ["Code", 1800, 4000], ["hindsight", 4000, 4100]);
    pass(4100);
    expect(await w.run("timing_start", { taskId: id })).toBe(T + 1800);
    await watch(60);
    expect(elapsed((await state()).running!)).toBe(60);
    await w.run("timing_earlier");
    expect(elapsed((await state()).running!)).toBe(2360);
    // Only once
    await w.run("timing_earlier");
    expect(await w.run("timing_stop")).toBe(2360);
    expect((await logs(id))[0].spans).toEqual([[T + 1800, T + 4160]]);
  });

  it("does not offer what is recorded, short, or over", async () => {
    const [a, b] = [await task("甲"), await task("乙")];
    await active(["Code", 0, 3600]);
    pass(3600);
    await w.run("log_add", { taskId: a, from: T, until: T + 2000 });
    expect(await w.run("timing_start", { taskId: b })).toBe(T + 2000);
    // The time of the task that ran until now is its own
    await watch(600);
    await active(["Code", 0, 4200]);
    expect(await w.run("timing_start", { taskId: a })).toBeNull();
    await w.run("timing_stop");
    pass(1200);
    expect(await w.run("timing_start", { taskId: b })).toBeNull();
    await w.run("timing_stop");
    await active(["Code", 5300, 5400]);
    expect(await w.run("timing_start", { taskId: b })).toBeNull();
  });

  it("offers it as well to who forgot to go on after a break", async () => {
    const id = await task();
    await w.run("timing_start", { taskId: id });
    await watch(600);
    await w.run("timing_toggle");
    await active(["Code", -600, 700], ["Code", 1200, 2400]);
    pass(1800);
    // The five-minute slots of the timeline begin with the first use in them
    expect(await w.run("timing_toggle")).toBe(T + 1200);
    await w.run("timing_earlier");
    expect((await state()).running).toMatchObject({ spans: [[T, T + 600], [T + 1200, T + 2400]], since: T + 2400 });
    // Nothing from before the break counts twice
    await w.run("timing_toggle");
    await active(["Code", -600, 2700]);
    pass(300);
    expect(await w.run("timing_toggle")).toBe(T + 2400);
  });

  it("starts even when the activity cannot be read", async () => {
    const id = await task();
    host.before = (_, sql) => { if (sql.includes("FROM activity")) throw new Error("disk I/O error"); };
    expect(await w.run("timing_start", { taskId: id })).toBeNull();
    expect((await state()).running).toMatchObject({ taskId: id });
  });

  it("keeps how long a task should take, and says when that is reached", async () => {
    const id = await task("写报告", { estimate: 30 });
    expect(await w.run<TaskDetail>("get_task", { taskId: id })).toMatchObject({ estimate: 30 });
    pass(1200);
    await w.run("log_add", { taskId: id, from: T, until: T + 1200 });
    await w.run("timing_start", { taskId: id });
    await w.run("timing_remind", { minutes: 10 });
    expect(await watch(1000)).toEqual({ title: "写报告", minutes: 30, estimate: true });
    expect(say.estimated("zh", "写报告", 90)).toBe("「写报告」用到预计的 1 小时 30 分了。");
    expect([say.estimated("en", "", 120), say.estimated("ja", "", 45)]).toEqual(["You have reached the 2h you expected.", "見込みの 45 分に達しました。"]);
    for (const estimate of [-1, 1.5, 60_001]) await expect(w.run("patch_task", { taskId: id, patch: { estimate } })).rejects.toThrow("预计用时");
    expect(await w.run("patch_task", { taskId: id, patch: { estimate: 0 } })).toMatchObject({ estimate: null });
  });
});

describe("reminders at the right moment", () => {
  const jobs = async () => { await w.store.pull(); return [...w.store.tables.job.values()]; };
  const happen = (...what: string[]) => w.store.write(tx => { fireCues(tx, what, now); return claimDue(tx, now); });

  it("come once, when an app is used or the user is back", async () => {
    const [a, b, c] = [await task("问老王", { cue: "app:WeChat" }), await task("浇花", { cue: "back" }), await task("做完了", { cue: "back" })];
    await w.run("complete_task", { taskId: c });
    expect(await jobs()).toEqual([]);
    expect(await happen("app:Code", "category:code")).toEqual([]);
    expect((await happen("app:WeChat", "category:chat")).map(j => [j.taskId, j.title, j.status])).toEqual([[a, "问老王", "pending"]]);
    expect(await w.run<TaskDetail>("get_task", { taskId: a })).toMatchObject({ cue: null });
    expect(await happen("app:WeChat")).toEqual([]);
    expect((await happen("back")).map(j => j.taskId)).toEqual([b]);
    // From here on they are like any other reminder
    await w.store.write(tx => finishJobs(tx, tx.all("job").map(j => ({ id: j.id, ok: true }))));
    expect((await w.run<{ title: string }[]>("alerts")).map(j => j.title).sort()).toEqual(["问老王", "浇花"].sort());
  });

  it("do not go with tasks that come again", async () => {
    const id = await task("周会", { cue: "back" });
    await w.run("patch_task", { taskId: id, patch: { repeatRule: "weekly", dueDate: "2026-12-28" } });
    expect(await w.run<TaskDetail>("get_task", { taskId: id })).toMatchObject({ cue: null });
    for (const cue of ["WeChat", "site:github.com", "app:"]) await expect(task("坏", { cue })).rejects.toThrow("提醒的时机");
  });

  it("find the plan that has just begun", async () => {
    const at = (time: string) => new Date("2026-12-26T" + time).getTime();
    const plan = (title: string, planFrom: string, planUntil?: string, more: object = {}) =>
      task(title, { planStart: "2026-12-26", planEnd: "2026-12-26", planFrom, ...(planUntil ? { planUntil } : {}), ...more });
    await plan("晨会", "09:00", "09:30");
    await plan("写方案", "14:00", "16:00");
    await plan("回邮件", "14:00");
    await task("几天的事", { planStart: "2026-12-26", planEnd: "2026-12-28", planFrom: "14:00" });
    const begun = (since: string, until: string) => w.store.read(tx => planBegun(tx, at(since), at(until))?.title ?? null);
    expect(await begun("13:59:50", "13:59:55")).toBeNull();
    expect(await begun("13:59:58", "14:00:03")).toBe("写方案");
    expect(await begun("14:00:03", "14:00:08")).toBeNull();
    // Back at the computer after it began, and after it was over
    expect(await begun("13:20:00", "15:10:00")).toBe("写方案");
    expect(await begun("08:00:00", "09:40:00")).toBeNull();
    expect(await begun("08:59:00", "09:10:00")).toBe("晨会");
    // The day before has nothing to do with it
    expect(await w.store.read(tx => planBegun(tx, at("09:05") - 86_400_000, at("09:05"))?.title)).toBe("晨会");
  });
});

describe("the island", () => {
  it("fits text to the width the island allows", () => {
    expect(fit("写报告", 20)).toBe("写报告");
    expect(fit("一二三四五六七八九十", 20)).toBe("一二三四五六七八九十");
    expect(fit("一二三四五六七八九十百", 20)).toBe("一二三四五六七八九…");
    expect(fit("abcdefghijklmnopqrstuvw", 20)).toBe("abcdefghijklmnopqr…");
    expect(fit("a\nb", 20)).toBe("a b");
    for (const c of ["⭐", "✅", "⏰", "☀", "📚", "가", "ㄅ", "🏳️‍🌈", "é", "·", "–"]) expect(width(fit(c.repeat(30), 20))).toBeLessThanOrEqual(20);
  });

  type Piece = { type: string; text?: { text: string }[] | string; size?: string; id?: string; name?: string; start: string; end: string; pausedAt?: string };
  /** As in src-tauri/src/island/content.rs. */
  const wide = [[0x1100, 0x115f], [0x231a, 0x231b], [0x23e9, 0x23f3], [0x2600, 0x27bf], [0x2b1b, 0x2b1c], [0x2b50, 0x2b50], [0x2b55, 0x2b55], [0x2e80, 0x303e],
    [0x3041, 0x33ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xa000, 0xa4cf], [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe30, 0xfe4f], [0xff00, 0xff60],
    [0xffe0, 0xffe6], [0x1f000, 0x1faff], [0x20000, 0x3fffd]];
  const width = (text: string) => Array.from(text).reduce((n, c) => n + (wide.some(([a, b]) => a <= c.codePointAt(0)! && c.codePointAt(0)! <= b) ? 2 : 1), 0);
  const words = (p: Piece) => (typeof p.text === "string" ? p.text : p.text!.map(t => t.text).join(""));
  /** The limits of docs/design/plugins/zh/island.md. */
  function check(content: unknown) {
    const c = content as { closed: { left: Piece; right: Piece }; open: { topRight: Piece; left: Piece[]; right: Piece[] } };
    expect(c.open.left.length).toBeLessThanOrEqual(3);
    expect(c.open.right.length).toBeLessThanOrEqual(2);
    for (const p of [c.closed.left, c.closed.right, c.open.topRight, ...c.open.left, ...c.open.right]) {
      if (p.type === "text") {
        expect(words(p)).not.toBe("");
        expect(width(words(p))).toBeLessThanOrEqual(p === c.closed.right ? 6 : p.size === "large" ? 8 : 20);
      }
      if (p.type === "button") expect(Buffer.byteLength(p.id!)).toBeLessThanOrEqual(64);
      if (p.type === "timer") {
        const start = Date.parse(p.start), end = Date.parse(p.end);
        expect(start).toBeLessThan(end);
        if (p.pausedAt) {
          expect(Date.parse(p.pausedAt)).toBeGreaterThanOrEqual(start);
          expect(Date.parse(p.pausedAt)).toBeLessThanOrEqual(end);
        }
      }
    }
    return c;
  }
  const show = async (ring: Ring | null = null, hide = false) => {
    await w.store.pull();
    return (["zh", "en", "ja"] as const).map(l => islandContent(new Tx(w.store.tables), l, hide, ring));
  };
  const time = (p: Piece) => (Date.parse(p.end) - Date.now()) / 1000;

  it("shows what the host accepts in every state and language", async () => {
    expect(await show()).toEqual([null, null, null]);
    const id = await task("很长很长很长很长很长很长很长的任务名");
    await w.run("timing_start", { taskId: id });
    const seen = [];
    for (const step of [0, 59 * 60, 41 * 3600]) { pass(step); seen.push(...await show()); }
    await w.run("timing_remind", { minutes: 3000 / 60 });
    await w.run("timing_stop");
    await w.run("timing_start", { taskId: id });
    await w.run("timing_remind", { minutes: 25 });
    pass(100);
    seen.push(...await show());
    await w.run("timing_toggle");
    seen.push(...await show(null, true));
    for (const shown of seen) check(shown!.content);
    expect(JSON.stringify(seen.slice(-3))).not.toContain("很长");
  });

  it("changes only when something happens, and never with the clock", async () => {
    // Every change takes the island away from other plugins
    const key = async () => (await show())[0]!.key;
    const still = async () => {
      const first = await key();
      for (const s of [1, 50, 3600]) { pass(s); expect(await key()).toBe(first); }
      return first;
    };
    await w.run("timing_start", { taskId: await task() });
    const keys = [await still()];
    await w.run("timing_remind", { minutes: 600 });
    keys.push(await still());
    await w.run("timing_remind", { minutes: 0 });
    await w.run("timing_toggle");
    keys.push(await still());
    await w.run("timing_toggle");
    keys.push(await still());
    expect(new Set(keys).size).toBe(4);
  });

  it("says since when, and after a break what was counted before", async () => {
    await w.run("timing_start", { taskId: await task() });
    pass(1500);
    const { closed, open } = check((await show())[0]!.content);
    expect([words(closed.right), words(open.left[1])]).toEqual(["计时中", "10:00 开始"]);
    await w.run("timing_toggle");
    expect(words(check((await show())[0]!.content).closed.right)).toBe("25 分");
    pass(600);
    await w.run("timing_toggle");
    expect((await show()).map(s => words(check(s!.content).open.left[1]))).toEqual(["25 分 · 10:35 继续", "25 min · since 10:35", "25 分 · 10:35 再開"]);
  });

  it("counts down to the end of what the user expected, with the time from before", async () => {
    const id = await task("写报告", { estimate: 60 });
    pass(1200);
    await w.run("log_add", { taskId: id, from: T, until: T + 1200 });
    await w.run("timing_start", { taskId: id });
    pass(300);
    const { closed: { right } } = check((await show())[0]!.content);
    expect(right.type).toBe("timer");
    expect(time(right)).toBe(3600 - 1200 - 300);
    expect(Date.parse(right.end) - Date.parse(right.start)).toBe(3_600_000);
    const first = (await show())[0]!.key;
    pass(2000);
    expect((await show())[0]!.key).toBe(first);
    // Paused, the ring stands still
    await w.run("timing_toggle");
    pass(9);
    check((await show())[0]!.content);
    await w.run("timing_toggle");
    // It took longer: from here on it only says since when
    pass(200);
    expect((await show())[0]!.key).not.toBe(first);
    expect(check((await show())[0]!.content).closed.right.type).toBe("text");
    // What the user asked for comes first
    await w.run("timing_remind", { minutes: 90 });
    expect(time(check((await show())[0]!.content).closed.right)).toBe(90 * 60 - 2500);
  });

  it("offers a task when its planned time begins", async () => {
    const { id: listId } = await w.run<{ id: string }>("create_list", { name: "论文" });
    const id = await task("很长很长很长很长很长很长很长的任务名", { listId, planStart: "2026-12-26", planEnd: "2026-12-26", planFrom: "09:00", planUntil: "10:30" });
    await w.store.pull();
    const plan = w.store.tables.task.get(id)!;
    for (const shown of [...await show({ plan }), ...await show({ plan: { ...plan, planUntil: null } })]) check(shown!.content);
    const { closed, open } = check((await show({ plan }))[0]!.content);
    expect([words(closed.right), words(open.topRight), ...open.right.map(b => b.id)]).toEqual(["9:00", "计划 9:00–10:30", "start:" + id, "skip"]);
    const hidden = (await show({ plan }, true)).map(s => check(s!.content));
    expect(JSON.stringify(hidden)).not.toMatch(/很长|论文/);
  });

  it("offers a reminder with two answers", async () => {
    const id = await task("交水电费", { remindAt: "2026-12-26T10:30" });
    pass(1800);
    const [job] = await w.store.write(tx => claimDue(tx));
    await w.store.write(tx => finishJobs(tx, [{ id: job.id, ok: true }]));
    for (const shown of await show({ job })) check(shown!.content);
    const { open } = check((await show({ job }))[0]!.content);
    expect(open.right.map(b => b.id)).toEqual(["done:" + id, "later:" + job.id]);
    expect(words(open.left[0])).toBe("交水电费");
    // Planned for now as well: to begin is closer at hand than to be done
    const both = (await show({ job, start: true })).map(s => check(s!.content));
    expect(both[0].open.right.map(b => b.id)).toEqual(["start:" + id, "later:" + job.id]);
    await w.run("snooze_alert", { id: job.id });
    const again = [...w.store.tables.job.values()][0];
    expect(again.id).toMatch(/^snooze:/);
    check((await show({ job: again }))[0]!.content);
    expect(JSON.stringify(await show({ job }, true))).not.toContain("水电费");
  });

  it("takes a reminder as seen when its task is started", async () => {
    const id = await task("交水电费", { remindAt: "2026-12-26T10:30" }), other = await task("别的", { remindAt: "2026-12-26T10:30" }), later = await task("明天的", { remindAt: "2026-12-27T10:30" });
    pass(1800);
    const due = await w.store.write(tx => claimDue(tx));
    await w.store.write(tx => finishJobs(tx, due.map(({ id }) => ({ id, ok: true }))));
    const left = () => [...w.store.tables.job.values()].map(j => j.taskId).sort();
    await w.run("timing_start", { taskId: id });
    expect(left()).toEqual([other, later].sort());
    // One that is still to come stays
    await w.run("timing_start", { taskId: later });
    expect(left()).toEqual([other, later].sort());
  });

  it("shows the project unless names are hidden", async () => {
    const { id: listId } = await w.run<{ id: string }>("create_list", { name: "秘密项目" });
    const id = await task("写方案", { listId, remindAt: "2026-12-26T10:30" });
    await w.run("timing_start", { taskId: id });
    pass(1800);
    const [job] = await w.store.write(tx => claimDue(tx));
    for (const ring of [null, { job }]) {
      const [open] = await show(ring), [hidden] = await show(ring, true);
      expect(check(open!.content).open.left.slice(0, 2).map(words)).toEqual(["写方案", "秘密项目"]);
      check(hidden!.content);
      expect(JSON.stringify(hidden)).not.toMatch(/写方案|秘密/);
    }
  });

  it("keeps its own words short", () => {
    for (const l of ["zh", "en", "ja"] as const) {
      for (const text of [say.task(l), say.timing(l), say.paused(l), say.away(l), say.later(l), say.complete(l), say.start(l), say.skip(l), say.planned(l) + " 10:00–11:30",
        say.since(l, "10:00", "11:30")]) expect(fit(text, 20)).toBe(text);
      // In the closed island
      expect(width(say.timing(l))).toBeLessThanOrEqual(6);
      for (const s of [0, 3540, 3600, 359_940]) expect(width(shortTime(l, s))).toBeLessThanOrEqual(6);
    }
    expect(shortTime("zh", 3900)).toBe("1:05");
  });
  it("counts in whole seconds", () => {
    const spans: Span[] = [[seconds(START), seconds(START + 1999)]];
    expect(total(spans)).toBe(1);
  });
});
