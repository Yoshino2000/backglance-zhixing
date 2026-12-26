import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupInfo, RestorePreview, TaskDetail, TaskSnapshot } from "../../src/api";
import { createBackup, listBackups, periodicBackup } from "../backend/backups";
import { Host, type Window } from "./host";

let host: Host, w: Window;
beforeEach(() => { host = new Host(); w = host.open(); });
afterEach(() => { vi.useRealTimers(); host.remove(); });
const create = (title: string, patch?: object) => w.run<TaskDetail>("create_task", { title, patch });
const open = async () => (await w.run<TaskSnapshot>("task_snapshot")).open.map(t => t.title).sort();
const preview = (backupPath: string) => w.run<RestorePreview>("restore_backup_isolated", { backupPath });

describe("backups", () => {
  it("brings the library back and keeps one of the state before", async () => {
    const t = await create("保留", { notes: "备注", remindAt: "2090-01-01T09:00" });
    await w.run("add_step", { taskId: t.id, title: "一步" });
    const calendars = [{ id: crypto.randomUUID(), name: "日历", color: "#112233", visible: false,
      events: [{ id: crypto.randomUUID(), date: "2026-12-31", name: "跨年", kind: "holiday", repeat: "yearly" }] }];
    await w.run("save_calendars", { calendars });
    await w.run("set_appearance", { theme: "sky", mode: "dark" });
    const saved = await w.run<BackupInfo>("create_backup");
    const before = await w.run<TaskDetail>("get_task", { taskId: t.id });
    await create("之后");
    await w.run("patch_task", { taskId: t.id, patch: { notes: "改了" } });
    await w.run("save_calendars", { calendars: [] });
    const p = await preview(saved.path);
    expect(p).toMatchObject({ taskCount: 1, titles: ["保留"], listCount: 1 });
    await w.run("restore_backup", { backupPath: saved.path, token: p.token });
    expect(w.events.filter(e => e === "restore-progress")).toHaveLength(3);
    expect(await open()).toEqual(["保留"]);
    expect(await w.run("get_task", { taskId: t.id })).toEqual(before);
    expect(await w.run("get_calendars")).toEqual(calendars);
    expect(await w.run("get_appearance")).toMatchObject({ mode: "dark" });
    const other = host.open();
    expect(await other.run("get_task", { taskId: t.id })).toEqual(before);
    const undo = (await w.run<BackupInfo[]>("list_backups")).find(b => b.kind === "restore")!;
    await w.run("restore_backup", { backupPath: undo.path, token: (await preview(undo.path)).token });
    expect(await open()).toEqual(["之后", "保留"].sort());
  });

  it("asks for a new preview when something changed after it", async () => {
    await create("一");
    const { path } = await w.run<BackupInfo>("create_backup");
    const { token } = await preview(path);
    await create("二");
    await expect(w.run("restore_backup", { backupPath: path, token })).rejects.toThrow("请重新预览");
    expect(await open()).toHaveLength(2);
  });

  it("does not show old reminders again after a restore", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-26T08:00"), toFake: ["Date"] });
    await create("提醒", { remindAt: "2026-12-26T09:00" });
    const { path } = await w.run<BackupInfo>("create_backup");
    vi.setSystemTime(new Date("2026-12-26T10:00"));
    await w.run("restore_backup", { backupPath: path, token: (await preview(path)).token });
    expect(await w.run("alerts")).toMatchObject([{ status: "missed" }]);
  });

  it("refuses a damaged backup", async () => {
    await create("一");
    const { path } = await w.run<BackupInfo>("create_backup");
    await w.store.execute("UPDATE backup_parts SET data = substr(data, 1, 40) WHERE id = ?", [path]);
    await expect(preview(path)).rejects.toThrow("备份完整性检查失败。");
  });

  it("keeps a limited number of automatic ones, and every one made by hand", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00"), toFake: ["Date"] });
    await periodicBackup(w.store);
    expect(await listBackups(w.store)).toEqual([]);
    await create("一");
    await createBackup(w.store, "manual");
    for (let i = 0; i < 40; i++) {
      await periodicBackup(w.store);
      await periodicBackup(w.store);
      vi.setSystemTime(Date.now() + 86_400_000);
    }
    const kinds = (await listBackups(w.store)).map(b => b.kind);
    expect(["daily", "weekly", "manual"].map(k => kinds.filter(x => x === k).length)).toEqual([7, 4, 1]);
    expect(host.peek("SELECT DISTINCT id FROM backup_parts")).toHaveLength(12);
  }, 30_000);

  it("moves a library to another computer as a file", async () => {
    await create("带走", { notes: "🎯 内容" });
    const text = await w.run<string>("export_data");
    const other = new Host();
    try {
      const o = other.open();
      await o.run("bootstrap");
      const added = await o.run<BackupInfo>("import_data", { text });
      expect(added).toMatchObject({ kind: "import", taskCount: 1 });
      expect((await o.run<TaskSnapshot>("task_snapshot")).open).toEqual([]);
      const p = await o.run<RestorePreview>("restore_backup_isolated", { backupPath: added.path });
      await o.run("restore_backup", { backupPath: added.path, token: p.token });
      expect((await o.run<TaskSnapshot>("task_snapshot")).open.map(t => t.title)).toEqual(["带走"]);
      expect(JSON.parse(await o.run<string>("export_data", { path: added.path })).tables).toEqual(JSON.parse(text).tables);
    } finally { other.remove(); }
  });

  it("refuses files that are not an export, or point at missing rows", async () => {
    await create("一");
    const data = JSON.parse(await w.run<string>("export_data"));
    const bad = (change: (d: typeof data) => void) => { const d = structuredClone(data); change(d); return JSON.stringify(d); };
    for (const text of ["", "{}", "[]", "null", bad(d => { d.tables.task[0].listId = "nope"; }), bad(d => { d.tables.task[0].title = 3; }),
      bad(d => { delete d.tables.step; }), bad(d => { d.tables.task.push(d.tables.task[0]); }), bad(d => { d.tables.list = []; }),
      bad(d => { delete d.tables.task[0].notes; })])
      await expect(w.run("import_data", { text })).rejects.toThrow("这不是知行插件导出的数据");
    await expect(w.run("import_data", { text: bad(d => { d.version = 3; }) })).rejects.toThrow("资料库版本较新");
    expect(await listBackups(w.store)).toEqual([]);
  });
});

describe("calendars", () => {
  const calendar = (events: object[] = [], over = {}) => ({ id: crypto.randomUUID(), name: "日历", color: "#112233", visible: true, events, ...over });
  const event = (over = {}) => ({ id: crypto.randomUUID(), date: "2026-05-01", name: "事", kind: "event", repeat: "none", ...over });
  it("rejects invalid data whole", async () => {
    const save = (...calendars: object[]) => w.run("save_calendars", { calendars });
    await save(calendar([event()]));
    const good = await w.run("get_calendars");
    for (const bad of [calendar([], { color: "red" }), calendar([], { name: "" }), calendar([], { id: "x" }), calendar([event({ date: "2026-02-30" })]),
      calendar([event({ date: "1900-01-01", repeat: "lunar" })]), calendar([event({ kind: "other" })]), calendar([event({ name: "长".repeat(121) })])])
      await expect(save(calendar(), bad)).rejects.toThrow();
    await expect(save(...Array.from({ length: 65 }, () => calendar()))).rejects.toThrow("最多 64 个");
    expect(await w.run("get_calendars")).toEqual(good);
  });

  it("does not overwrite calendars another window changed", async () => {
    const other = host.open();
    await w.run("get_calendars"); await other.run("get_calendars");
    const theirs = calendar([event()]);
    await other.run("save_calendars", { calendars: [theirs] });
    await expect(w.run("save_calendars", { calendars: [calendar()] })).rejects.toThrow("另一个窗口");
    expect(w.events).toContain("calendars-changed");
    expect(await w.run("get_calendars")).toEqual([theirs]);
    await w.run("save_calendars", { calendars: [] });
    await w.run("save_calendars", { calendars: [calendar()] });
  });
});
