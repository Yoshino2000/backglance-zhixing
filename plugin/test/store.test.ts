import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TaskDetail, TaskSnapshot } from "../../src/api";
import { byteLength, pack } from "../backend/store";
import { Host, type Window } from "./host";

let host: Host, a: Window, b: Window;
beforeEach(() => { host = new Host(); a = host.open(); b = host.open(); });
afterEach(() => host.remove());
const create = (w: Window, title: string, patch?: object) => w.run<TaskDetail>("create_task", { title, patch });
const titles = async (w: Window) => (await w.run<TaskSnapshot>("task_snapshot")).open.map(t => t.title).sort();
const commits = () => host.calls.filter(c => c.params.sql.startsWith("INSERT INTO commits")).length;

describe("two copies of the library", () => {
  it("creates the library once when both open it at the same moment", async () => {
    const [x, y] = await Promise.all([a.run<{ workspaceId: string }>("bootstrap"), b.run<{ workspaceId: string }>("bootstrap")]);
    expect(x.workspaceId).toBe(y.workspaceId);
    expect(await a.run("list_lists")).toHaveLength(1);
  });

  it("keeps every change when both write at once", async () => {
    await Promise.all(Array.from({ length: 24 }, (_, i) => create(i % 2 ? a : b, "任务 " + i)));
    expect(await titles(a)).toHaveLength(24);
    expect(await titles(a)).toEqual(await titles(b));
    expect(await titles(host.open())).toEqual(await titles(a));
  });

  it("runs a command again on the rows of the other copy", async () => {
    const t = await create(a, "同一任务");
    await b.run("get_task", { taskId: t.id });
    let raced = false;
    host.before = async (_, sql) => {
      if (raced || !sql.startsWith("INSERT INTO commits")) return;
      raced = true;
      await b.run("patch_task", { taskId: t.id, patch: { importance: 2 } });
    };
    await a.run("patch_task", { taskId: t.id, patch: { notes: "备注" } });
    expect(await b.run("get_task", { taskId: t.id })).toMatchObject({ importance: 2, notes: "备注" });
  });

  it("reports the rows another copy changed, and not its own", async () => {
    await a.run("bootstrap"); await b.run("bootstrap");
    const seen: string[] = [];
    b.store.onRemote = changes => seen.push(...changes.map(c => c.kind));
    await create(b, "自己的");
    expect(seen).toEqual([]);
    await create(a, "别人的");
    await b.store.pull();
    expect(seen).toContain("task");
  });

  it("reads everything again after its tombstones are gone", async () => {
    const t = await create(a, "会消失", { notes: "x" });
    await b.run("get_task", { taskId: t.id });
    await a.run("delete_task", { taskId: t.id });
    const { token } = await a.run<{ token: string }>("trash_preview");
    await a.run("empty_trash", { token });
    a.store.rev += 2000; // as if 2000 commits had followed
    await a.store.clean();
    a.store.rev -= 2000;
    expect(host.peek("SELECT * FROM records WHERE data IS NULL")).toEqual([]);
    await b.store.pull();
    expect(b.store.tables.task.has(t.id)).toBe(false);
    expect([...b.store.tables.gone.keys()]).toEqual([...a.store.tables.gone.keys()]);
  });
});

describe("one commit", () => {
  it("does not write when nothing changes", async () => {
    const t = await create(a, "不变");
    await a.run("complete_task", { taskId: t.id });
    const after = commits();
    await a.run("complete_task", { taskId: t.id });
    expect(commits()).toBe(after);
  });

  it("writes a change larger than one value completely or not at all", async () => {
    await a.run("bootstrap");
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const calendars = [{
      id: crypto.randomUUID(), name: "大日历", color: "#315ACB", visible: true,
      events: Array.from({ length: 6000 }, (_, i) =>
        ({ id: crypto.randomUUID(), date: day(i % 900), name: "日程 " + i, kind: "event", repeat: "none" })),
    }];
    host.before = (_, sql) => { if (sql.startsWith("INSERT INTO commits")) throw new Error("disk I/O error"); };
    await expect(a.run("save_calendars", { calendars })).rejects.toThrow("disk I/O error");
    host.before = () => {};
    expect(await b.run("get_calendars")).toEqual([]);
    expect(host.peek("SELECT count(*) AS n FROM staging")).not.toEqual([{ n: 0 }]);
    await a.run("save_calendars", { calendars });
    expect(await b.run("get_calendars")).toEqual(calendars);
    const inserted = host.calls.filter(c => c.params.sql.startsWith("INSERT INTO staging"));
    expect(inserted.length).toBeGreaterThan(2);
    // One new event in it is one small commit
    const before = host.calls.length;
    calendars[0].events.splice(3000, 0, { id: crypto.randomUUID(), date: "2026-05-05", name: "插入", kind: "event", repeat: "none" });
    calendars[0].events.pop();
    await a.run("save_calendars", { calendars });
    expect(await b.run("get_calendars")).toEqual(calendars);
    expect(host.calls.slice(before).length).toBeGreaterThan(0);
  }, 30_000);

  it("knows that a commit went through when its reply is lost", async () => {
    await a.run("bootstrap");
    let lost = false;
    host.after = (_, sql) => { if (!lost && sql.startsWith("INSERT INTO commits")) { lost = true; throw new Error("no reply"); } };
    await create(a, "一次");
    expect(lost).toBe(true);
    expect(await titles(b)).toEqual(["一次"]);
    expect(await titles(a)).toEqual(["一次"]);
  });

  it("tells the user what to do about storage", async () => {
    host.before = () => { throw new Error("plugin has no permission: storage_mb"); };
    expect(await a.run("recovery_status")).toMatchObject({ ready: false, error: "请在 Backglance 的插件设置里允许知行使用磁盘空间。" });
    host.before = () => {};
    expect(await a.run("recovery_status")).toMatchObject({ ready: true });
    host.before = (_, sql) => { if (sql.startsWith("INSERT")) throw new Error("database or disk is full"); };
    await expect(create(a, "x")).rejects.toThrow("知行的存储空间已满，请先删除旧备份。");
  });

  it("splits rows by bytes, not characters", () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ kind: "gone" as const, id: "汉".repeat(300) + i, row: { id: "字" } }));
    const parts = pack(rows, 5000);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) expect(byteLength(part)).toBeLessThanOrEqual(5000);
    expect(parts.flatMap(p => JSON.parse(p))).toHaveLength(50);
    expect(() => pack(rows, 500)).toThrow("内容过长");
  });
});
