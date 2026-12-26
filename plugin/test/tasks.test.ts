// The Rust tests of m1.rs, steps.rs, projects.rs, schedule.rs and trash.rs, on the plugin's backend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListItem, StepPatch, TaskAlert, TaskDetail, TaskPatch, TaskRow, TaskSnapshot, TrashPreview } from "../../src/api";
import type { Days } from "../backend/commands";
import { successor } from "../backend/hash";
import { collectMissed, percent, rebasePending } from "../backend/tasks";
import { Host, type Window } from "./host";

let host: Host, w: Window;
beforeEach(() => { host = new Host(); w = host.open(); });
afterEach(() => { vi.useRealTimers(); host.remove(); });

const create = (title: string, listId?: string, inToday = false, patch?: TaskPatch) =>
  w.run<TaskDetail>("create_task", { title, listId, inToday, patch });
const patch = (taskId: string, change: TaskPatch) => w.run<TaskDetail>("patch_task", { taskId, patch: change });
const get = (taskId: string) => w.run<TaskDetail>("get_task", { taskId });
const query = (view: string, listId?: string, search?: string) => w.run<TaskRow[]>("query_tasks", { view, listId, search });
const addStep = (taskId: string, title: string) => w.run<TaskDetail>("add_step", { taskId, title });
const editStep = (stepId: string, change: StepPatch) => w.run<TaskDetail>("edit_step", { stepId, patch: change });
const list = (name: string, color?: string) => w.run<ListItem>("create_list", { name, color });
const jobs = async (status = "pending") => {
  await w.store.pull();
  return [...w.store.tables.job.values()].filter(j => j.status === status);
};
/** The same file read by a program that has just started. */
const restart = () => { w = host.open(); };
const at = (local: string) => vi.useFakeTimers({ now: new Date(local), toFake: ["Date"] });

describe("tasks", () => {
  it("starts empty, trims titles and survives a restart", async () => {
    expect(await query("all")).toEqual([]);
    await expect(create("   ")).rejects.toThrow("请输入任务名称。");
    const t = await create("  买牛奶  ", undefined, true);
    restart();
    expect((await query("today")).map(r => [r.id, r.title])).toEqual([[t.id, "买牛奶"]]);
  });

  it("keeps the task at midnight, but not in today", async () => {
    at("2027-03-15T20:00");
    await create("跨日任务", undefined, true);
    expect(await query("today")).toHaveLength(1);
    at("2027-03-16T00:01");
    expect(await query("today")).toHaveLength(0);
    expect(await query("all")).toHaveLength(1);
  });

  it("offers what was left over from the last day with a list", async () => {
    const left = () => w.run<string[]>("left_over");
    at("2027-03-11T20:00");
    await create("更早的", undefined, true);
    at("2027-03-12T20:00");
    const [open, done, deleted] = [await create("没做完", undefined, true), await create("做完了", undefined, true), await create("不做了", undefined, true)];
    await w.run("complete_task", { taskId: done.id });
    await w.run("delete_task", { taskId: deleted.id });
    expect(await left()).not.toContain(open.id);
    // A weekend in between
    at("2027-03-15T09:00");
    expect(await left()).toEqual([open.id]);
    await patch(open.id, { inToday: true });
    expect(await left()).toEqual([]);
  });

  it("remembers on which days a task was on the list", async () => {
    const picked = async (from: string, until: string) => (await w.run<Days>("days", { from, until })).picked;
    at("2027-03-08T09:00");
    const [open, done, off] = [await create("一直没做", undefined, true), await create("后来做完", undefined, true), await create("又拿掉了", undefined, true)];
    await patch(off.id, { inToday: false });
    at("2027-03-09T09:00");
    await patch(open.id, { inToday: true });
    const other = await create("从来没排", undefined, false);
    at("2027-03-16T18:00");
    await w.run("complete_task", { taskId: done.id });
    await w.run("complete_task", { taskId: other.id });
    // Written down only after it was done
    const now = Date.now() / 1000;
    await w.run("log_new", { title: "补记的", from: now - 7200, until: now - 3600 });
    expect(await picked("2027-03-08", "2027-03-14")).toEqual({ [open.id]: ["2027-03-08", "2027-03-09"], [done.id]: ["2027-03-08"] });
    expect(await picked("2027-03-09", "2027-03-09")).toEqual({ [open.id]: ["2027-03-09"] });
    // In the week it was finished, the list of the week before still counts as a plan
    expect(await picked("2027-03-15", "2027-03-21")).toEqual({ [done.id]: ["2027-03-08"] });
  });

  it("does not let an old note replace a newer one", async () => {
    const t = await create("同时编辑");
    const draft: TaskPatch = { notes: "本机草稿", description: "", expectedNotes: t.notes, expectedDescription: t.description };
    await patch(t.id, { description: "另一个窗口保留的描述" });
    await expect(patch(t.id, draft)).rejects.toThrow("备注已更改");
    const remote = await patch(t.id, { notes: "远程修改", description: "" });
    await expect(patch(t.id, draft)).rejects.toThrow("备注已更改");
    expect((await get(t.id)).notes).toBe("远程修改");
    const merged = await patch(t.id, { ...draft, expectedNotes: remote.notes, notes: "远程修改 + 本机草稿" });
    expect(merged.notes).toBe("远程修改 + 本机草稿");
  });

  it("checks the whole schedule before an undo", async () => {
    const t = await create("截止时间");
    const saved = await patch(t.id, { dueDate: "2090-02-10" });
    const undo = (s: TaskDetail): TaskPatch => ({
      dueDate: "", expectedSchedule: {
        planStart: s.planStart, planEnd: s.planEnd, planFrom: s.planFrom, planUntil: s.planUntil, dueDate: s.dueDate,
        dueTime: s.dueTime, remindAt: s.remindAt, advance: s.advance, repeatRule: s.repeatRule,
      },
    });
    const newer = await patch(t.id, { remindAt: "2090-02-09T10:00" });
    await expect(patch(t.id, undo(saved))).rejects.toThrow("时间设置已变更");
    expect(await get(t.id)).toMatchObject({ remindAt: newer.remindAt, dueDate: saved.dueDate });
    await patch(t.id, { notes: "无关修改" });
    expect(await patch(t.id, undo(newer))).toMatchObject({ dueDate: null, notes: "无关修改" });
  });

  it("keeps the id when a task moves to another project", async () => {
    const work = await list("工作", "#315ACB"), life = await list("生活", "#11664F");
    await w.run("rename_list", { listId: life.id, name: "个人生活" });
    const t = await create("移动任务", work.id);
    await patch(t.id, { listId: life.id });
    restart();
    expect(await get(t.id)).toMatchObject({ id: t.id, listName: "个人生活" });
  });

  it("keeps everything through trash, restore and restart", async () => {
    const { id, listId } = await create("普通任务", undefined, true);
    await addStep(id, "保留这个步骤");
    await patch(id, { notes: "保留备注", remindAt: "2090-02-09T10:00", importance: 2 });
    expect(await jobs()).toHaveLength(1);
    await w.run("delete_task", { taskId: id });
    restart();
    for (const view of ["today", "all", "important", "planned", "completed"]) expect(await query(view)).toEqual([]);
    expect((await query("trash", undefined, "普通")).map(t => t.id)).toEqual([id]);
    expect(await jobs()).toHaveLength(0);
    await w.run("restore_task", { taskId: id });
    expect(await get(id)).toMatchObject({ listId, notes: "保留备注", inToday: true, steps: [{ title: "保留这个步骤" }] });
    expect(await jobs()).toHaveLength(1);
    await w.run("complete_task", { taskId: id });
    await w.run("delete_task", { taskId: id });
    expect(await query("completed")).toEqual([]);
    await w.run("restore_task", { taskId: id });
    expect((await query("completed")).map(t => t.id)).toEqual([id]);
    expect(await jobs()).toHaveLength(0);
  });

  it("creates a task and its schedule together or not at all", async () => {
    await expect(create("错误时间", undefined, true, { remindAt: "invalid" })).rejects.toThrow("请检查日期");
    expect(await query("all")).toEqual([]);
    const t = await create("测试提醒", undefined, true, { remindAt: "2020-03-15T12:30" });
    expect(await w.store.write(tx => collectMissed(tx))).toBe(1);
    expect(await w.store.write(tx => collectMissed(tx))).toBe(0);
    const [alert, ...others] = await w.run<TaskAlert[]>("alerts");
    expect(others).toEqual([]);
    expect(alert).toMatchObject({ title: "测试提醒", taskId: t.id, status: "missed" });
    await w.run("dismiss_alert", { id: alert.id });
    expect(await w.run("alerts")).toEqual([]);
  });

  it("does not count a repeating task without an alert as planned", async () => {
    const t = await create("每周整理", undefined, false, { dueDate: "2030-02-01", repeatRule: "weekly" });
    expect(await query("planned")).toEqual([]);
    expect(await query("all")).toHaveLength(1);
    await patch(t.id, { remindAt: "2030-02-01T08:30" });
    expect(await query("planned")).toHaveLength(1);
  });

  it("moves the reminder with a monthly repeat, and rejects impossible dates whole", async () => {
    const t = await create("周报", undefined, true,
      { dueDate: "2030-01-31", dueTime: "09:00", advance: 30, repeatRule: "monthly:31" });
    expect(t.remindAt).toBe("2030-01-31T08:30");
    await expect(patch(t.id, { dueDate: "2030-02-30", title: "改了一半" })).rejects.toThrow();
    expect((await get(t.id)).title).toBe("周报");
    await patch(t.id, { progress: 100 });
    const open = await query("all");
    expect(open.map(r => r.remindAt)).toEqual(["2030-02-28T08:30"]);
    expect(open[0].id).toBe(successor(t.id));
    await w.run("delete_task", { taskId: open[0].id });
    expect(await jobs()).toHaveLength(0);
  });

  it("searches for exactly the typed characters", async () => {
    for (const title of ["hello", "完成 75%", "a_b", "go!", "100!%"]) await create(title, undefined, true);
    for (const [term, count] of [["%", 2], ["_", 1], ["!", 2], ["!%", 1], ["HELLO", 1]] as const) {
      expect(await query("all", undefined, term)).toHaveLength(count);
      expect(await w.run("search_task_ids", { search: term })).toHaveLength(count);
    }
  });

  it("gives the same rows and order in the snapshot and in the views", async () => {
    const archive = await list("已归档"), removed = await list("已移除");
    const archived = (await create("匹配归档", archive.id)).id;
    await w.run("archive_list", { listId: archive.id, archived: true });
    const trash = (await create("已删除", removed.id)).id;
    await addStep(trash, "匹配子步骤 20!%_");
    await addStep(trash, "匹配子步骤二");
    await w.run("remove_list", { listId: removed.id, trash: true, expected: 1 });
    const note = (await create("在今天", undefined, true, { notes: "匹配备注" })).id;
    const done = (await create("完成", undefined, false, { progress: 100, description: "匹配描述" })).id;
    for (let i = 0; i < 5; i++) {
      const { id } = await create("其他任务 " + i, undefined, false, { progress: 100 });
      if (i >= 3) await w.run("delete_task", { taskId: id });
    }
    const snapshot = await w.run<TaskSnapshot>("task_snapshot");
    for (const [view, rows] of [["all", snapshot.open], ["completed", snapshot.done], ["trash", snapshot.trash]] as const)
      expect(rows).toEqual((await query(view)).map(r => ({ ...r, steps: [] })));
    expect([snapshot.open.length, snapshot.done.length, snapshot.trash.length]).toEqual([2, 4, 3]);
    const summary = (taskId: string) => w.run<TaskRow | null>("task_summary", { taskId });
    expect((await summary(note))?.inToday).toBe(true);
    expect((await summary(done))?.completed).toBe(true);
    expect(await summary(archived)).not.toBeNull();
    expect(await summary(trash)).toBeNull();
    expect(await summary("missing")).toBeNull();
    expect(await w.run("project_steps", { listId: removed.id })).toEqual({});
    expect(await w.run("search_task_ids", { search: "   " })).toEqual([]);
    expect(await w.run("search_task_ids", { search: "20!%_" })).toEqual([trash]);
    expect((await query("trash", undefined, "匹配"))[0].steps).toHaveLength(2);
    expect((await w.run<string[]>("search_task_ids", { search: "  匹配  " })).sort()).toEqual([archived, trash, note, done].sort());
  });

  it("reports completion once, and only for a change made here", async () => {
    const t = await create("写方案", undefined, true);
    await addStep(t.id, "列提纲");
    await addStep(t.id, "写正文");
    expect((await patch(t.id, { importance: 2, description: "提交终稿", notes: "客户要一页说明", progress: 45 })).progress).toBe(45);
    expect(w.events).toEqual([]);
    expect(await w.run("complete_task", { taskId: t.id })).toBe(false);
    expect(await w.run("complete_task", { taskId: t.id })).toBe(false);
    expect(w.events).toEqual(["local-task-completed"]);
    expect((await get(t.id)).progress).toBe(100);
    const reopened = await w.run<TaskDetail>("reopen_task", { taskId: t.id });
    expect(reopened).toMatchObject({ progress: 45, completed: false });
    expect(reopened.steps).toHaveLength(2);
  });

  it("restores the progress a task had before it was finished", async () => {
    const t = await create("无步骤", undefined, false, { progress: 45 });
    await w.run("complete_task", { taskId: t.id });
    expect(await w.run("reopen_task", { taskId: t.id })).toMatchObject({ progress: 45, completed: false });
  });
});

describe("steps", () => {
  it("limits new names, but keeps old long ones usable", async () => {
    const t = await create("步骤长度"), long = "字".repeat(301);
    await expect(addStep(t.id, long)).rejects.toThrow("步骤名称需为 1–300 个字符。");
    const { steps: [{ id }] } = await addStep(t.id, "🎯".repeat(300));
    await expect(editStep(id, { title: long })).rejects.toThrow("步骤名称需为 1–300 个字符。");
    await w.store.write(tx => tx.put("step", { ...tx.get("step", id)!, title: long }));
    expect((await w.run<TaskDetail>("toggle_step", { stepId: id })).steps[0]).toMatchObject({ done: true, title: long });
  });

  it("rolls weights and dates up into the task", async () => {
    const project = await list("项目");
    const { id } = await create("设计", project.id, true);
    const other = await create("不属于项目"), deleted = await create("已删除", project.id);
    await addStep(other.id, "无关");
    await addStep(deleted.id, "回收站");
    await w.run("delete_task", { taskId: deleted.id });
    const first = (await addStep(id, "详细设计")).steps[0].id, last = (await addStep(id, "初稿")).steps[1].id;
    await editStep(first, { planStart: "2030-01-10", planEnd: "2030-01-20", planFrom: "09:00", planUntil: "12:00", weight: 40, progress: 50 });
    const t = await editStep(last, { planStart: "2030-01-01" });
    expect(await w.run("project_steps", { listId: project.id })).toEqual({ [id]: t.steps });
    const row = await w.run<TaskRow>("task_summary", { taskId: id });
    expect(row).toMatchObject({ steps: [], progress: 20, stepStart: "2030-01-01", stepEnd: "2030-01-20" });
    expect((await w.run<TaskSnapshot>("task_snapshot")).open.find(x => x.id === id)).toEqual(row);
    await editStep(first, { planStart: "" });
    expect((await w.run<TaskRow>("task_summary", { taskId: id })).stepEnd).toBe("2030-01-01");
    await patch(id, { progress: 100 });
    expect((await get(id)).steps.every(s => s.done)).toBe(true);
    expect((await w.run<TaskSnapshot>("task_snapshot")).done[0].progress).toBe(100);
  });

  it("shares the rest between automatic steps", () => {
    const s = (progress: number, weight: number | null = null) => ({ progress, weight });
    expect(percent([s(100, 40), s(0), s(0)])).toBe(40);
    expect(percent([s(100, 40), s(100), s(0)])).toBe(70);
    expect(percent([s(100), s(100)])).toBe(100);
    expect(percent([s(100, 99), s(99, 1)])).toBe(99);
    expect(percent([s(100, 80), s(0, 80), s(0)])).toBe(33);
  });

  it("changes weights only from the values on screen", async () => {
    const t = await create("占比");
    const a = (await addStep(t.id, "一")).steps[0].id, b = (await addStep(t.id, "二")).steps[1].id;
    const weights = (x: number | null, y: number | null, before: [number | null, number | null] = [null, null]) =>
      editStep(a, { weights: [{ id: a, before: before[0], weight: x }, { id: b, before: before[1], weight: y }] });
    await expect(weights(60, 50)).rejects.toThrow("占比合计应为 100%");
    await expect(weights(100, null)).rejects.toThrow("占比合计应为 100%");
    expect((await weights(30, null)).steps.map(s => s.weight)).toEqual([30, null]);
    await expect(weights(50, 50)).rejects.toThrow("步骤或占比已变化");
    expect((await weights(30, 70, [30, null])).steps.map(s => s.weight)).toEqual([30, 70]);
    expect((await w.run<TaskDetail>("toggle_step", { stepId: a })).progress).toBe(30);
  });

  it("puts each step back where it was when the task is reopened", async () => {
    const t = await create("恢复步骤");
    const a = (await addStep(t.id, "一")).steps[0].id;
    const b = (await addStep(t.id, "二")).steps[1].id;
    await editStep(a, { progress: 100 });
    await editStep(b, { progress: 30 });
    await w.run("complete_task", { taskId: t.id });
    expect((await w.run<TaskDetail>("reopen_task", { taskId: t.id })).steps.map(s => s.progress)).toEqual([100, 30]);
  });

  it("rejects half a plan", async () => {
    const t = await create("步骤排期"), id = (await addStep(t.id, "一")).steps[0].id;
    await expect(editStep(id, { planStart: "2030-01-10", planEnd: "2030-01-09" })).rejects.toThrow("请检查步骤的起止时间。");
    await expect(editStep(id, { planStart: "2030-01-10", planFrom: "10:00", planUntil: "09:00" })).rejects.toThrow("结束时间需要晚于开始时间。");
    expect((await editStep(id, { planStart: "2030-01-10", planUntil: "09:00" })).steps[0])
      .toMatchObject({ planEnd: "2030-01-10", planFrom: null, planUntil: null });
  });
});

describe("projects", () => {
  it("keeps the inbox, and brings a deleted project back with its tasks", async () => {
    const [inbox] = await w.run<ListItem[]>("list_lists");
    expect(inbox).toMatchObject({ isInbox: true, name: "收集箱" });
    await expect(w.run("archive_list", { listId: inbox.id, archived: true })).rejects.toThrow("收集箱不能改名、归档或删除。");
    const p = await list("摄影展"), a = await create("选片", p.id, false, { remindAt: "2090-01-01T09:00" }), b = await create("布展", p.id);
    await expect(w.run("remove_list", { listId: p.id, trash: true, expected: 1 })).rejects.toThrow("任务数有变动");
    await w.run("remove_list", { listId: p.id, trash: true, expected: 2 });
    expect(await jobs()).toHaveLength(0);
    expect(await w.run("deleted_lists")).toMatchObject([{ name: "摄影展", retained: 0, trashed: 2 }]);
    await w.run("restore_task", { taskId: b.id });
    expect((await get(b.id)).listId).toBe(inbox.id);
    await w.run("restore_list", { listId: p.id });
    expect((await get(a.id)).listId).toBe(p.id);
    expect((await get(b.id)).listId).toBe(inbox.id);
    expect(await jobs()).toHaveLength(1);

    await w.run("remove_list", { listId: p.id, trash: false, expected: 1 });
    expect(await get(a.id)).toMatchObject({ listId: inbox.id });
    expect(await w.run("deleted_lists")).toMatchObject([{ retained: 1, trashed: 0 }]);
    await w.run("restore_list", { listId: p.id });
    expect((await get(a.id)).listId).toBe(p.id);
  });

  it("reorders from the order on screen, around hidden rows", async () => {
    const ids: string[] = [];
    for (const name of ["一", "二", "三", "四"]) ids.push((await list(name)).id);
    await w.run("archive_list", { listId: ids[1], archived: true });
    const seen = [ids[0], ids[2], ids[3]], next = [ids[3], ids[0], ids[2]];
    await expect(w.run("reorder_projects", { ids: next, expectedIds: ids })).rejects.toThrow("项目列表已变化");
    await w.run("reorder_projects", { ids: next, expectedIds: seen });
    const lists = await w.run<ListItem[]>("list_lists", { includeArchived: true });
    expect(lists.filter(l => !l.archived && !l.isInbox).map(l => l.id)).toEqual(next);
    expect(lists.find(l => l.id === ids[1])!.sortOrder).toBe(2);
    expect(lists.filter(l => !l.isInbox).map(l => l.sortOrder)).toEqual([1, 2, 3, 4]);

    const tasks = [await create("a", ids[0]), await create("b", ids[0]), await create("c", ids[0])].map(t => t.id);
    await w.run("reorder_tasks", { listId: ids[0], ids: [tasks[2], tasks[0], tasks[1]], expectedIds: tasks });
    expect((await query("list", ids[0])).map(t => t.title)).toEqual(["c", "a", "b"]);
    await expect(w.run("reorder_tasks", { listId: ids[0], ids: tasks, expectedIds: tasks })).rejects.toThrow("任务列表已变化");
  });

  it("checks names and colours", async () => {
    await expect(list("  ")).rejects.toThrow("请输入清单名称。");
    await expect(list("x", "red")).rejects.toThrow("颜色无效");
    const p = await list("x");
    await expect(w.run("edit_list", { listId: p.id, name: "y", color: "#12345g", project: true })).rejects.toThrow("颜色无效");
    expect((await w.run<ListItem[]>("list_lists")).find(l => l.id === p.id)!.name).toBe("x");
  });
});

describe("reminders", () => {
  it("snoozes one delivery and keeps the schedule", async () => {
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), original = day + "T09:00";
    const { id } = await create("Daily", undefined, false, { repeatRule: "daily", remindAt: original, advance: -1 });
    const expected = new Date(original + ":00").toISOString();
    expect((await jobs())[0].fireAt).toBe(expected);
    await w.store.write(tx => tx.all("job").forEach(j => tx.put("job", { ...j, fireAt: "2000-01-01T00:00:00.000Z" })));
    await w.store.write(tx => rebasePending(tx));
    expect((await jobs())[0].fireAt).toBe(expected);
    await w.store.write(tx => tx.all("job").forEach(j => tx.put("job", { ...j, status: "sent" })));
    const [alert] = await w.run<TaskAlert[]>("alerts");
    expect(alert.taskId).toBe(id);
    await w.run("snooze_alert", { id: alert.id });
    await w.store.write(tx => rebasePending(tx));
    await expect(w.run("snooze_alert", { id: alert.id })).rejects.toThrow("提醒已变更");
    expect(await w.run("alerts")).toEqual([]);
    expect((await get(id)).remindAt).toBe(original);
    const delay = (Date.parse((await jobs())[0].fireAt) - Date.now()) / 1000;
    expect(delay).toBeGreaterThan(590);
    expect(delay).toBeLessThanOrEqual(600);
    expect(await w.run("complete_task", { taskId: id })).toBe(true);
    expect(await w.run("complete_task", { taskId: id })).toBe(false);
    const next = (await query("all"))[0];
    const tomorrow = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    expect(next.remindAt).toBe(tomorrow + "T09:00");
    await w.run("delete_task", { taskId: next.id });
    await w.run("reopen_task", { taskId: id });
    expect(await w.run("complete_task", { taskId: id })).toBe(false);
  });
});

describe("trash", () => {
  it("asks again when the trash changed, backs up first, and never brings a purged repeat back", async () => {
    const p = await list("旧项目"), kept = await create("留下", p.id);
    const repeat = await create("每日", undefined, false, { dueDate: "2090-01-01", repeatRule: "daily" });
    await w.run("complete_task", { taskId: repeat.id });
    const next = successor(repeat.id);
    await w.run("delete_task", { taskId: next });
    await w.run("remove_list", { listId: p.id, trash: false, expected: 1 });
    const old = await w.run<TrashPreview>("trash_preview");
    expect(old).toMatchObject({ tasks: 1, projects: 1, taskIds: [next], logs: 0 });
    const extra = await create("新删除");
    await w.run("delete_task", { taskId: extra.id });
    await expect(w.run("empty_trash", { token: old.token })).rejects.toThrow("回收站已变化");
    expect(await w.run("list_backups")).toEqual([]);
    const { token } = await w.run<TrashPreview>("trash_preview");
    expect(await w.run("empty_trash", { token })).toMatchObject({ kind: "event", taskCount: 2, trashCount: 2 });
    expect(await query("trash")).toEqual([]);
    expect(await get(kept.id)).toMatchObject({ listName: "收集箱" });
    expect(await w.run("deleted_lists")).toEqual([]);
    await w.run("reopen_task", { taskId: repeat.id });
    expect(await w.run("complete_task", { taskId: repeat.id })).toBe(false);
    expect((await query("all")).map(t => t.id)).toEqual([kept.id]);
    await expect(w.run("empty_trash", { token: (await w.run<TrashPreview>("trash_preview")).token })).rejects.toThrow("回收站已经为空。");
  });
});
