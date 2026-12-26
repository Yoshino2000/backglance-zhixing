// Lists, tasks, steps and their reminders. Ported from m1.rs, steps.rs, projects.rs, schedule.rs and
// trash.rs of the desktop app: same checks, same messages, same order of effects.
import type {
  ListItem, RemovedList, StepItem, StepPatch, TaskAlert, TaskDetail, TaskPatch, TaskRow, TaskSnapshot,
} from "../../src/api";
import { fail } from "./error";
import { hex, sha256, successor } from "./hash";
import { dropLinks, resumeLinks } from "./links";
import type { JobRow, ListRow, StepData, TaskData, Tx } from "./state";
import {
  day, dayText, fireTime, isoNow, localStamp, nextInterval, relativeReminder, stamp, stampText, todayKey,
  validateSchedule,
} from "./time";

const COLOR = "#315ACB";
export const INBOX_NAME = "收集箱";
const uuid = () => crypto.randomUUID();
const length = (text: string) => Array.from(text).length;
const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const blankToNull = (value: string | null | undefined) => value?.trim() || null;
const inOrder = (a: { sortOrder: number; id: string }, b: { sortOrder: number; id: string }) =>
  a.sortOrder - b.sortOrder || text(a.id, b.id);
const taskOrder = (a: TaskData, b: TaskData) =>
  a.sortOrder - b.sortOrder || text(a.createdAt, b.createdAt) || text(a.id, b.id);

export const inboxId = (tx: Tx) => tx.meta("workspace")!.inboxId;

function task(tx: Tx, id: string): TaskData {
  return tx.get("task", id) ?? fail("任务不存在或已被删除，请刷新后重试。");
}
function stepsOf(tx: Tx, taskId: string): StepData[] {
  return tx.all("step").filter(s => s.taskId === taskId).sort(inOrder);
}
function stepsByTask(tx: Tx): Map<string, StepData[]> {
  const groups = new Map<string, StepData[]>();
  for (const s of tx.all("step")) {
    const group = groups.get(s.taskId);
    if (group) group.push(s);
    else groups.set(s.taskId, [s]);
  }
  for (const group of groups.values()) group.sort(inOrder);
  return groups;
}
const stepItem = (s: StepData): StepItem => ({
  id: s.id, title: s.title, done: s.progress === 100, progress: s.progress, weight: s.weight,
  planStart: s.planStart, planEnd: s.planEnd, planFrom: s.planFrom, planUntil: s.planUntil, sortOrder: s.sortOrder,
});
const inToday = (tx: Tx, taskId: string, today: string) => !!tx.get("today", taskId + "|" + today)?.selected;

function rowOf(tx: Tx, t: TaskData, list: ListRow, today: string): TaskRow {
  return {
    steps: [], id: t.id, sortOrder: t.sortOrder, completedAt: t.completedAt, listId: t.listId, listName: list.name,
    listColor: list.color, title: t.title, importance: t.importance, progress: t.progress, completed: !!t.completedAt,
    inToday: inToday(tx, t.id, today), planFrom: t.planFrom, planUntil: t.planUntil, remindAt: t.remindAt,
    advance: t.advance, repeatRule: t.repeatRule, dueDate: t.dueDate, dueTime: t.dueTime, planStart: t.planStart,
    planEnd: t.planEnd, estimate: t.estimate, cue: t.cue,
  };
}
function withBounds(row: TaskRow, steps: StepData[] = []): TaskRow {
  const starts = steps.map(s => s.planStart ?? s.planEnd).filter(v => v !== null);
  const ends = steps.map(s => s.planEnd ?? s.planStart).filter(v => v !== null);
  if (starts.length) row.stepStart = starts.reduce((a, b) => (b < a ? b : a));
  if (ends.length) row.stepEnd = ends.reduce((a, b) => (b > a ? b : a));
  return row;
}

// ---------------------------------------------------------------- lists

export function listLists(tx: Tx, includeArchived: boolean): ListItem[] {
  const open = new Map<string, number>();
  for (const t of tx.all("task")) if (!t.deletedAt && !t.completedAt) open.set(t.listId, (open.get(t.listId) ?? 0) + 1);
  return tx.all("list").filter(l => !l.deletedAt && (includeArchived || !l.archivedAt))
    .sort((a, b) => Number(b.isInbox) - Number(a.isInbox) || a.sortOrder - b.sortOrder || text(a.name, b.name) || text(a.id, b.id))
    .map(l => ({
      id: l.id, name: l.name, color: l.color, sortOrder: l.sortOrder, isInbox: l.isInbox, isProject: l.icon === "project",
      archived: !!l.archivedAt, archivedAt: l.archivedAt, openCount: open.get(l.id) ?? 0,
    }));
}

const listName = (name: string) => name.trim() || fail("请输入清单名称。");
const checkColor = (color: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color : fail("颜色无效"));

export function createList(tx: Tx, name: string, color: string = COLOR): ListItem {
  const now = isoNow();
  const row: ListRow = {
    // Keep the positions of archived and recoverable projects available on restore
    id: uuid(), name: listName(name), color: checkColor(color), icon: "list",
    sortOrder: tx.all("list").reduce((n, l) => Math.max(n, l.sortOrder), 0) + 1,
    isInbox: false, archivedAt: null, createdAt: now, updatedAt: now, deletedAt: null,
  };
  tx.put("list", row);
  return listLists(tx, true).find(l => l.id === row.id)!;
}

function mutableList(tx: Tx, id: string): ListRow {
  const list = tx.get("list", id);
  if (!list || list.deletedAt) return fail("清单已被移除，请重新选择。");
  if (list.isInbox) fail("收集箱不能改名、归档或删除。");
  return list;
}
function editListRow(tx: Tx, id: string, change: Partial<ListRow>) {
  tx.put("list", { ...mutableList(tx, id), ...change, updatedAt: isoNow() });
}
export const renameList = (tx: Tx, id: string, name: string) => editListRow(tx, id, { name: listName(name) });
export const setListProject = (tx: Tx, id: string, enabled: boolean) =>
  editListRow(tx, id, { icon: enabled ? "project" : "list" });
export function archiveList(tx: Tx, id: string, archived: boolean) {
  if (!archived) resumeLinks(tx, id);
  editListRow(tx, id, { archivedAt: archived ? isoNow() : null });
}
export const editList = (tx: Tx, id: string, name: string, color: string, project: boolean) =>
  editListRow(tx, id, { name: listName(name), color: checkColor(color), icon: project ? "project" : "list" });

function liveList(tx: Tx, id: string) {
  const list = tx.get("list", id);
  if (!list || list.deletedAt) fail("清单已被移除，请重新选择。");
}

/** Puts `ids` into the free positions, skipping those that belong to hidden rows. */
function renumber(current: string[], ids: string[], expected: string[], reserved: Set<number>, changed: string,
  move: (id: string, position: number) => void) {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
  const members = new Set(current);
  if (!same(current, expected) || ids.length !== current.length || !ids.every(id => members.delete(id))) fail(changed);
  if (same(current, ids)) return;
  let position = 0;
  for (const id of ids) {
    do position++; while (reserved.has(position));
    move(id, position);
  }
}
export function reorderProjects(tx: Tx, ids: string[], expected: string[]) {
  const lists = tx.all("list");
  renumber(listLists(tx, false).filter(l => !l.isInbox).map(l => l.id), ids, expected,
    new Set(lists.filter(l => l.archivedAt || l.deletedAt).map(l => l.sortOrder)),
    "项目列表已变化，请刷新后重试", (id, sortOrder) => {
      const list = tx.get("list", id)!;
      if (list.sortOrder !== sortOrder) tx.put("list", { ...list, sortOrder, updatedAt: isoNow() });
    });
}
export function reorderTasks(tx: Tx, listId: string, ids: string[], expected: string[]) {
  const list = tx.get("list", listId);
  const tasks = tx.all("task").filter(t => t.listId === listId);
  const visible = list && !list.deletedAt && !list.archivedAt && !list.isInbox;
  const current = visible ? tasks.filter(t => !t.deletedAt).sort(inOrder).map(t => t.id) : [];
  if (!current.length) fail("任务列表已变化，请刷新后重试");
  renumber(current, ids, expected, new Set(tasks.filter(t => t.deletedAt).map(t => t.sortOrder)),
    "任务列表已变化，请刷新后重试", (id, sortOrder) => {
      const t = task(tx, id);
      if (t.sortOrder !== sortOrder) save(tx, { ...t, sortOrder });
    });
}

export function removeList(tx: Tx, id: string, trash: boolean, expected: number) {
  const list = mutableList(tx, id);
  const at = isoNow();
  const tasks = tx.all("task").filter(t => t.listId === id && !t.deletedAt);
  if (tasks.length !== expected) fail("任务数有变动，请刷新后重新确认。");
  tx.put("list", { ...list, archivedAt: null, deletedAt: at, updatedAt: at });
  for (const t of tasks) {
    save(tx, { ...t, removedFrom: id, listId: trash ? id : inboxId(tx), deletedAt: trash ? at : null });
    if (trash) syncReminder(tx, t.id);
  }
}
export function deletedLists(tx: Tx): RemovedList[] {
  const inbox = inboxId(tx);
  const counts = new Map<string, { retained: number; trashed: number }>();
  for (const t of tx.all("task")) {
    if (!t.removedFrom || (t.listId !== t.removedFrom && t.listId !== inbox)) continue;
    const count = counts.get(t.removedFrom) ?? { retained: 0, trashed: 0 };
    count[t.deletedAt ? "trashed" : "retained"]++;
    counts.set(t.removedFrom, count);
  }
  return tx.all("list").filter(l => l.deletedAt && !l.isInbox).sort((a, b) => text(b.deletedAt!, a.deletedAt!))
    .map(l => ({
      id: l.id, name: l.name, color: l.color, isProject: l.icon === "project",
      ...counts.get(l.id) ?? { retained: 0, trashed: 0 },
    }));
}
export function restoreList(tx: Tx, id: string) {
  const list = tx.get("list", id);
  if (!list || list.isInbox || !list.deletedAt) return fail("找不到已删除的清单。");
  tx.put("list", { ...list, deletedAt: null, updatedAt: isoNow() });
  const inbox = inboxId(tx);
  for (const t of tx.all("task")) {
    // Tasks restored one by one or moved elsewhere have lost their group marker
    if (t.removedFrom !== id || !(t.listId === id || (t.listId === inbox && !t.deletedAt))) continue;
    save(tx, { ...t, listId: id, removedFrom: null, deletedAt: null });
    if (t.deletedAt) syncReminder(tx, t.id);
  }
}

// ---------------------------------------------------------------- reading tasks

export function taskSnapshot(tx: Tx): TaskSnapshot {
  const today = todayKey(), steps = stepsByTask(tx);
  const open: TaskData[] = [], done: TaskData[] = [], trash: TaskData[] = [];
  for (const t of tx.all("task")) {
    // Trashed tasks stay visible even when their list was deleted too
    if (t.deletedAt) trash.push(t);
    else if (!tx.get("list", t.listId) || tx.get("list", t.listId)!.deletedAt) continue;
    else (t.completedAt ? done : open).push(t);
  }
  done.sort((a, b) => text(b.completedAt!, a.completedAt!) || text(a.id, b.id));
  const rows = (tasks: TaskData[]) => tasks.filter(t => tx.get("list", t.listId))
    .map(t => withBounds(rowOf(tx, t, tx.get("list", t.listId)!, today), steps.get(t.id)));
  return { open: rows(open.sort(taskOrder)), done: rows(done), trash: rows(trash.sort(taskOrder)) };
}
export function taskSummary(tx: Tx, id: string): TaskRow | null {
  const t = tx.get("task", id), list = t && tx.get("list", t.listId);
  if (!t || !list || t.deletedAt || list.deletedAt) return null;
  return withBounds(rowOf(tx, t, list, todayKey()), stepsOf(tx, id));
}
function matches(t: TaskData, steps: StepData[] | undefined, term: string): boolean {
  const has = (value: string) => value.toLowerCase().includes(term);
  return has(t.title) || has(t.description) || has(t.notes) || !!steps?.some(s => has(s.title));
}
export function searchTaskIds(tx: Tx, search: string): string[] {
  const term = search.trim().toLowerCase();
  if (!term) return [];
  const steps = stepsByTask(tx);
  return tx.all("task").filter(t => (t.deletedAt || !tx.get("list", t.listId)?.deletedAt) && matches(t, steps.get(t.id), term))
    .map(t => t.id);
}
export function queryTasks(tx: Tx, view: string, listId = "", search = ""): TaskRow[] {
  const today = todayKey(), steps = stepsByTask(tx), term = search.trim().toLowerCase();
  const wanted = (t: TaskData): boolean => {
    if (view === "trash") return !!t.deletedAt;
    if (t.deletedAt || tx.get("list", t.listId)?.deletedAt) return false;
    if (view === "completed") return !!t.completedAt;
    if (t.completedAt) return false;
    switch (view) {
      case "today": return inToday(tx, t.id, today);
      case "important": return t.importance === 2;
      case "planned": return !!t.remindAt || !!(t.dueDate && t.dueTime) || (!t.repeatRule && !!(t.planStart || t.dueDate));
      case "list": return t.listId === listId;
      default: return true;
    }
  };
  return tx.all("task").filter(t => wanted(t) && (!term || matches(t, steps.get(t.id), term)))
    .sort(view === "completed" ? (a, b) => text(b.completedAt!, a.completedAt!) || text(a.id, b.id) : taskOrder)
    .map(t => ({ ...rowOf(tx, t, tx.get("list", t.listId)!, today), steps: (steps.get(t.id) ?? []).map(stepItem) }));
}
export function projectSteps(tx: Tx, listId: string): Record<string, StepItem[]> {
  const steps = stepsByTask(tx);
  const out: Record<string, StepItem[]> = {};
  if (tx.get("list", listId)?.deletedAt) return out;
  for (const t of tx.all("task")) {
    const items = steps.get(t.id);
    if (t.listId === listId && !t.deletedAt && items) out[t.id] = items.map(stepItem);
  }
  return out;
}
export function getTask(tx: Tx, id: string): TaskDetail {
  const t = task(tx, id);
  return {
    id, listId: t.listId, listName: tx.get("list", t.listId)?.name ?? "", title: t.title, importance: t.importance,
    description: t.description, notes: t.notes, progress: t.progress, completed: !!t.completedAt,
    inToday: inToday(tx, id, todayKey()), planFrom: t.planFrom, planUntil: t.planUntil, remindAt: t.remindAt,
    advance: t.advance, repeatRule: t.repeatRule, planStart: t.planStart, planEnd: t.planEnd, dueDate: t.dueDate,
    dueTime: t.dueTime, estimate: t.estimate, cue: t.cue, steps: stepsOf(tx, id).map(stepItem),
  };
}

// ---------------------------------------------------------------- changing tasks

function save(tx: Tx, t: TaskData) {
  tx.put("task", { ...t, updatedAt: isoNow(), revision: t.revision + 1 });
}

export function createTask(tx: Tx, title: string, listId = inboxId(tx), today = false, patch?: TaskPatch): TaskDetail {
  title = title.trim() || fail("请输入任务名称。");
  liveList(tx, listId);
  const id = uuid(), now = isoNow();
  tx.put("task", {
    id, listId, title, importance: 1, description: "", notes: "",
    sortOrder: tx.all("task").reduce((n, t) => (t.listId === listId && !t.deletedAt ? Math.max(n, t.sortOrder) : n), 0) + 1,
    progress: 0, progressBefore: null, completedAt: null, createdAt: now, updatedAt: now, deletedAt: null, revision: 1,
    planStart: null, planEnd: null, planFrom: null, planUntil: null, dueDate: null, dueTime: null, remindAt: null,
    advance: -1, repeatRule: "", previousId: null, removedFrom: null, estimate: null, cue: null,
  });
  if (today) setToday(tx, id, true);
  return patch ? patchTask(tx, id, patch) : getTask(tx, id);
}

export function setToday(tx: Tx, taskId: string, selected: boolean) {
  const date = todayKey();
  tx.put("today", { id: taskId + "|" + date, taskId, date, selected });
}
/** Tasks of the last day that had any, when they are still open. */
export function leftOver(tx: Tx): string[] {
  const today = todayKey();
  const before = tx.all("today").filter(row => row.selected && row.date < today);
  const last = before.reduce((date, row) => (row.date > date ? row.date : date), "");
  return before.filter(row => row.date === last).map(row => row.taskId).filter(id => {
    const t = tx.get("task", id);
    return !!t && !t.completedAt && !t.deletedAt && !inToday(tx, id, today);
  });
}

export function patchTask(tx: Tx, id: string, patch: TaskPatch): TaskDetail {
  if (patch.progress != null) setAllSteps(tx, id, patch.progress);
  return patchInner(tx, id, patch);
}

const schedule = ["planStart", "planEnd", "planFrom", "planUntil", "dueDate", "dueTime", "remindAt", "advance", "repeatRule"] as const;
const whole = (n: number) => Number.isInteger(n) && n >= 0 && n <= 100;
/** In minutes. */
const LONGEST = 60_000;
const CUE = /^back$|^(app|category):.{1,300}$/s;

function patchInner(tx: Tx, id: string, patch: TaskPatch): TaskDetail {
  const old = task(tx, id);
  // Checked in the same commit as the change: another window may have saved a different note meanwhile
  if ((patch.expectedNotes != null && patch.expectedNotes !== old.notes)
    || (patch.expectedDescription != null && patch.expectedDescription !== old.description))
    fail("备注已更改，请核对两个版本后再保存。");
  const expected = patch.expectedSchedule;
  if (expected && schedule.some(key => (expected[key] ?? null) !== old[key])) fail("时间设置已变更，已取消本次操作。");

  const wasDone = !!old.completedAt;
  const title = (patch.title ?? old.title).trim();
  if (!title || length(title) > 300) fail("任务名称需为 1–300 个字符。");
  const listId = patch.listId ?? old.listId;
  liveList(tx, listId);
  const progress = patch.progress ?? old.progress;
  if (!whole(progress)) fail("进度必须是 0 到 100 的整数。");
  const planStart = blankToNull(patch.planStart ?? old.planStart);
  const planEnd = blankToNull(patch.planEnd ?? old.planEnd);
  if (planStart && planEnd && planEnd < planStart) fail("结束日不得早于开始日。");
  const dueDate = blankToNull(patch.dueDate ?? old.dueDate);
  const dueTime = dueDate && blankToNull(patch.dueTime ?? old.dueTime);
  const planFrom = planStart && blankToNull(patch.planFrom ?? old.planFrom);
  const planUntil = planFrom && blankToNull(patch.planUntil ?? old.planUntil);
  const advance = patch.advance ?? old.advance;
  const repeatRule = patch.repeatRule ?? old.repeatRule;
  const remindAt = advance >= 0 ? relativeReminder(dueDate, dueTime, advance) : blankToNull(patch.remindAt ?? old.remindAt);
  validateSchedule({ planStart, planEnd, planFrom, planUntil, dueDate, dueTime, remindAt, repeatRule });
  const estimate = (patch.estimate ?? old.estimate) || null;
  if (estimate !== null && !(Number.isInteger(estimate) && estimate > 0 && estimate <= LONGEST)) fail("预计用时需在 1 分钟到 1000 小时之间。");
  // It comes only once, so it does not go with a task that comes again
  const cue = repeatRule ? null : blankToNull(patch.cue ?? old.cue);
  if (cue !== null && !CUE.test(cue)) fail("请检查提醒的时机。");

  const done = progress === 100;
  save(tx, {
    ...old, title, listId, removedFrom: listId === old.listId ? old.removedFrom : null,
    importance: Math.min(2, Math.max(0, patch.importance ?? old.importance)),
    description: patch.description ?? old.description, notes: patch.notes ?? old.notes,
    progress, progressBefore: done && old.progress < 100 ? old.progress : old.progressBefore,
    completedAt: done ? old.completedAt ?? isoNow() : null,
    planStart, planEnd, planFrom, planUntil, dueDate, dueTime, remindAt, advance, repeatRule, estimate, cue,
  });
  if (patch.inToday != null) setToday(tx, id, patch.inToday);
  if (patch.remindAt != null || remindAt !== old.remindAt || advance !== old.advance || wasDone !== done) syncReminder(tx, id);
  else for (const job of jobsOf(tx, id)) if (job.status === "pending") tx.put("job", { ...job, title });
  if (!wasDone && done && repeatRule) repeatNext(tx, id);
  return getTask(tx, id);
}

/** Returns whether finishing the task created its next occurrence. */
export function completeTask(tx: Tx, id: string): boolean {
  if (task(tx, id).completedAt) return false;
  const existing = () => tx.all("task").some(t => t.previousId === id);
  const before = existing();
  patchTask(tx, id, { progress: 100 });
  return !before && existing();
}
export function reopenTask(tx: Tx, id: string): TaskDetail {
  const steps = stepsOf(tx, id);
  if (steps.length) {
    const saved = steps.some(s => s.saved !== null);
    for (const s of steps) {
      if (s.progress === 100 && (s.saved !== null || !saved)) tx.put("step", { ...s, progress: s.saved ?? 0, saved: null });
    }
    rollUp(tx, id);
    return getTask(tx, id);
  }
  const t = task(tx, id);
  save(tx, { ...t, completedAt: null, progress: t.progressBefore ?? 0 });
  syncReminder(tx, id);
  return getTask(tx, id);
}
export function deleteTask(tx: Tx, id: string) {
  const t = task(tx, id);
  if (!t.deletedAt) save(tx, { ...t, removedFrom: null, deletedAt: isoNow() });
  syncReminder(tx, id);
}
export function restoreTask(tx: Tx, id: string) {
  const t = task(tx, id), list = tx.get("list", t.listId);
  save(tx, { ...t, listId: list && !list.deletedAt ? t.listId : inboxId(tx), removedFrom: null, deletedAt: null });
  syncReminder(tx, id);
}

/** On which days tasks were on the list of the day: between two dates, and for tasks finished then, ever
 * before. What was written down only after it was done was on no list. */
export function pickedDays(tx: Tx, from: string, until: string): Record<string, string[]> {
  const picked: Record<string, string[]> = {};
  for (const { taskId, date, selected } of tx.all("today")) {
    const t = selected && date <= until ? tx.get("task", taskId) : undefined;
    if (!t || (t.completedAt && t.createdAt >= t.completedAt)) continue;
    const done = t.completedAt ? todayKey(Date.parse(t.completedAt)) : "";
    if (date >= from || (done >= from && done <= until)) (picked[taskId] ??= []).push(date);
  }
  return picked;
}

function repeatNext(tx: Tx, id: string) {
  if (tx.all("task").some(t => t.previousId === id)) return;
  const prev = task(tx, id), newId = successor(id);
  const base = prev.planStart ?? prev.dueDate ?? prev.remindAt?.slice(0, 10);
  if (!base) return fail("请检查日期、时间或重复规则。");
  const delta = nextInterval(day(base), prev.repeatRule, prev.remindAt, localStamp());
  const shift = (d: string | null) => d && dayText(day(d) + delta);
  if (tx.get("gone", "b:" + newId)) return;
  const now = isoNow();
  tx.put("task", {
    ...prev, id: newId, progress: 0, progressBefore: null, completedAt: null, createdAt: now, updatedAt: now,
    deletedAt: null, revision: 1, planStart: shift(prev.planStart), planEnd: shift(prev.planEnd), dueDate: shift(prev.dueDate),
    remindAt: prev.remindAt && stampText(stamp(prev.remindAt) + delta * 1440), previousId: id, removedFrom: null,
  });
  for (const s of stepsOf(tx, id)) {
    tx.put("step", {
      ...s, id: successor(s.id), taskId: newId, progress: 0, saved: null,
      planStart: shift(s.planStart), planEnd: shift(s.planEnd),
    });
  }
  syncReminder(tx, newId);
}

// ---------------------------------------------------------------- steps

function stepTitle(title: string): string {
  title = title.trim();
  if (!title || length(title) > 300) fail("步骤名称需为 1–300 个字符。");
  return title;
}
export function addStep(tx: Tx, taskId: string, title: string): TaskDetail {
  title = stepTitle(title);
  task(tx, taskId);
  tx.put("step", {
    id: uuid(), taskId, title, progress: 0, saved: null, weight: null,
    sortOrder: stepsOf(tx, taskId).reduce((n, s) => Math.max(n, s.sortOrder), 0) + 1,
    planStart: null, planEnd: null, planFrom: null, planUntil: null,
  });
  rollUp(tx, taskId);
  return getTask(tx, taskId);
}
function setAllSteps(tx: Tx, taskId: string, n: number) {
  if (!whole(n)) fail("进度应为 0 至 100 的整数");
  const steps = stepsOf(tx, taskId);
  const unfinished = steps.some(s => s.progress < 100);
  for (const s of steps) {
    if (s.progress !== n) tx.put("step", { ...s, saved: n === 100 ? s.progress : null, progress: n });
    else if (n === 100 && unfinished) tx.put("step", { ...s, saved: null });
  }
}

// Integer shares, so that the same steps always give the same percentage. When the weights add up
// to too much, treat them as relative.
export function percent(items: { progress: number; weight: number | null }[]): number {
  if (items.every(s => s.progress === 100)) return 100;
  const assigned = items.reduce((n, s) => n + (s.weight ?? 0), 0);
  const automatic = items.filter(s => s.weight === null).length;
  const share = (w: number | null) =>
    automatic === 0 ? w ?? 1
      : assigned >= 100 ? (w === null ? assigned : w * (items.length - automatic))
        : (w === null ? 100 - assigned : w * automatic);
  const denominator = Math.max(1, items.reduce((n, s) => n + share(s.weight), 0));
  const total = items.reduce((n, s) => n + share(s.weight) * s.progress, 0);
  return Math.min(99, Math.floor((total + Math.floor(denominator / 2)) / denominator));
}
function rollUp(tx: Tx, taskId: string) {
  const items = stepsOf(tx, taskId);
  if (!items.length) return;
  const progress = percent(items), t = task(tx, taskId);
  if (progress !== t.progress && !t.deletedAt) patchInner(tx, taskId, { progress });
}

function checkWeights(weights: (number | null)[]) {
  if (weights.some(w => w !== null && !(Number.isInteger(w) && w >= 1 && w <= 100))) fail("占比应为 1 至 100 的整数");
  const sum = weights.reduce<number>((n, w) => n + (w ?? 0), 0);
  if (weights.includes(null) ? sum >= 100 : sum !== 100) fail("占比合计应为 100%，请为自动分配的步骤留出余量。");
}
function checkPlan(p: Pick<StepData, "planStart" | "planEnd" | "planFrom" | "planUntil">) {
  if (!p.planStart !== !p.planEnd || (p.planEnd ?? "") < (p.planStart ?? "")
    || (!p.planStart && (p.planFrom || p.planUntil)) || (!p.planFrom && p.planUntil)
    || [p.planFrom, p.planUntil].some(t => t && !/^.{2}:.{2}$/.test(t))) fail("请检查步骤的起止时间。");
  validateSchedule(p);
}
function step(tx: Tx, id: string): StepData {
  return tx.get("step", id) ?? fail("步骤或占比已变化，请重新调整。");
}
export const taskOfStep = (tx: Tx, id: string) => step(tx, id).taskId;
export function toggleStep(tx: Tx, id: string): TaskDetail {
  const s = step(tx, id);
  return editStep(tx, id, { progress: s.progress === 100 ? s.saved ?? 0 : 100 });
}
export function editStep(tx: Tx, id: string, p: StepPatch): TaskDetail {
  const s = step(tx, id);
  if (p.weights) {
    // Compare the whole set first: an old draft must not undo newer weights or miss a new step
    const { weights, ...others } = p, current = stepsOf(tx, s.taskId);
    if (Object.values(others).some(v => v != null) || current.length !== weights.length
      || current.some((c, i) => c.id !== weights[i].id || c.weight !== weights[i].before))
      fail("步骤或占比已变化，请重新调整。");
    checkWeights(weights.map(w => w.weight));
    current.forEach((c, i) => { if (c.weight !== weights[i].weight) tx.put("step", { ...c, weight: weights[i].weight }); });
    rollUp(tx, s.taskId);
    return getTask(tx, s.taskId);
  }
  // Long names of old steps stay usable until they are renamed
  const title = p.title != null ? stepTitle(p.title) : s.title;
  const n = p.progress ?? s.progress;
  if (!whole(n)) fail("进度应为 0 至 100 的整数");
  const weight = (p.weight ?? s.weight) || null;
  if (weight !== null && !(Number.isInteger(weight) && weight >= 1 && weight <= 100)) fail("占比应为 1 至 100 的整数");
  const planStart = (p.planStart ?? s.planStart) || null;
  const planEnd = planStart && ((p.planEnd ?? s.planEnd) || planStart);
  const planFrom = planStart && ((p.planFrom ?? s.planFrom) || null);
  const planUntil = planFrom && ((p.planUntil ?? s.planUntil) || null);
  checkPlan({ planStart, planEnd, planFrom, planUntil });
  tx.put("step", {
    ...s, title, weight, planStart, planEnd, planFrom, planUntil,
    saved: s.progress === n ? s.saved : n === 100 ? s.progress : null, progress: n,
  });
  if (p.weight != null && weight !== s.weight) checkWeights(stepsOf(tx, s.taskId).map(i => i.weight));
  rollUp(tx, s.taskId);
  return getTask(tx, s.taskId);
}

// ---------------------------------------------------------------- reminders

const jobsOf = (tx: Tx, taskId: string) => tx.all("job").filter(j => j.taskId === taskId);
/** A job is removed once it is read or cancelled: only waiting and unread ones are stored. */
export function syncReminder(tx: Tx, taskId: string) {
  for (const job of jobsOf(tx, taskId)) tx.del("job", job.id);
  const t = task(tx, taskId);
  if (t.completedAt || t.deletedAt || !t.remindAt) return;
  tx.put("job", {
    id: uuid(), taskId, title: t.title, fireAt: fireTime(t.remindAt, t.advance), status: "pending", createdAt: isoNow(),
  });
}
const unread = (job: JobRow) => job.status === "missed" || job.status === "sent" || job.status === "failed";
function liveTask(tx: Tx, job: JobRow) {
  const t = tx.get("task", job.taskId);
  return t && !t.completedAt && !t.deletedAt ? t : undefined;
}
export function alerts(tx: Tx): TaskAlert[] {
  return tx.all("job").filter(j => unread(j) && liveTask(tx, j)).sort((a, b) => text(b.fireAt, a.fireAt))
    .map(j => ({ id: j.id, kind: "task:" + j.taskId, taskId: j.taskId, title: liveTask(tx, j)!.title, fireAt: j.fireAt, status: j.status }));
}
export function dismissAlert(tx: Tx, id: string) {
  const job = tx.get("job", id);
  if (job && unread(job)) tx.del("job", id);
}
/** Whoever starts on a task has seen its reminders. */
export function dismissAlerts(tx: Tx, taskId: string) {
  for (const job of jobsOf(tx, taskId)) dismissAlert(tx, job.id);
}
export function snoozeAlert(tx: Tx, id: string) {
  const job = tx.get("job", id), t = job && liveTask(tx, job);
  if (!job || !t || !unread(job)) return fail("提醒已变更，请刷新后重试。");
  tx.put("job", {
    id: "snooze:" + uuid(), taskId: job.taskId, title: t.title, fireAt: isoNow(Date.now() + 600_000), status: "pending",
    createdAt: isoNow(),
  });
  tx.del("job", id);
}
/** Reminds of the tasks that waited for one of these: something in front, or the return to the computer. */
export function fireCues(tx: Tx, happened: readonly string[], now = Date.now()) {
  for (const t of tx.all("task")) {
    if (!t.cue || !happened.includes(t.cue) || t.completedAt || t.deletedAt) continue;
    save(tx, { ...t, cue: null });
    tx.put("job", { id: "cue:" + uuid(), taskId: t.id, title: t.title, fireAt: isoNow(now), status: "pending", createdAt: isoNow(now) });
  }
}
/** A plan without an end is taken to last this long, in minutes. */
const HALF = 30;
/** The task whose planned time began after `since` and is not over yet. */
export function planBegun(tx: Tx, since: number, now = Date.now()): TaskData | null {
  const date = todayKey(now), at = stamp(localStamp(now)), after = stamp(localStamp(since)), minute = (time: string) => stamp(date + "T" + time);
  return tx.all("task").filter(t => {
    if (t.completedAt || t.deletedAt || t.repeatRule || t.planStart !== date || (t.planEnd && t.planEnd !== date) || !t.planFrom) return false;
    const from = minute(t.planFrom);
    return from > after && from <= at && at < (t.planUntil ? minute(t.planUntil) : from + (t.estimate ?? HALF));
  }).reduce<TaskData | null>((last, t) => (last && last.planFrom! >= t.planFrom! ? last : t), null);
}
/** Reminders are wall times: after the time zone changes, waiting ones move with the clock. */
export function rebasePending(tx: Tx) {
  for (const job of tx.all("job")) {
    const t = liveTask(tx, job);
    if (job.status !== "pending" || /^(snooze|cue):/.test(job.id) || !t?.remindAt) continue;
    const fireAt = fireTime(t.remindAt, t.advance);
    if (fireAt !== job.fireAt) tx.put("job", { ...job, fireAt });
  }
}
/** Marks reminders that came due while nothing was running. Returns how many. */
export function collectMissed(tx: Tx, now = Date.now()): number {
  const limit = isoNow(now - 90_000);
  const late = tx.all("job").filter(j => j.status === "pending" && j.fireAt < limit);
  for (const job of late) tx.put("job", { ...job, status: "missed" });
  return late.length;
}
/** Takes the reminders that are due now. A claimed one is never sent a second time. */
export function claimDue(tx: Tx, now = Date.now()): JobRow[] {
  const due = tx.all("job").filter(j => j.status === "pending" && j.fireAt <= isoNow(now)).sort((a, b) => text(a.fireAt, b.fireAt));
  for (const job of due) tx.put("job", { ...job, status: "claimed" });
  return due;
}
export function finishJobs(tx: Tx, results: { id: string; ok: boolean }[]) {
  for (const { id, ok } of results) {
    const job = tx.get("job", id);
    if (job?.status === "claimed") tx.put("job", { ...job, status: ok ? "sent" : "failed" });
  }
}
/** The program stopped while sending: nobody knows whether these were shown. */
export function recoverClaimed(tx: Tx) {
  for (const job of tx.all("job")) if (job.status === "claimed") tx.put("job", { ...job, status: "missed" });
}
export const nextFire = (tx: Tx) =>
  tx.all("job").reduce<string | null>((min, j) => (j.status === "pending" && (!min || j.fireAt < min) ? j.fireAt : min), null);

// ---------------------------------------------------------------- trash

/** `logs`: the time records of these tasks, which go with them. */
export type TrashPreview = { tasks: number; projects: number; logs: number; taskIds: string[]; token: string };

export function trashPreview(tx: Tx): TrashPreview {
  const tasks = tx.all("task").filter(t => t.deletedAt).sort((a, b) => text(a.id, b.id));
  const lists = tx.all("list").filter(l => l.deletedAt && !l.isInbox).sort((a, b) => text(a.id, b.id));
  const deleted = new Set(tasks.map(t => t.id));
  const steps = tx.all("step").filter(s => deleted.has(s.taskId)).sort((a, b) => text(a.id, b.id));
  return {
    tasks: tasks.length, projects: lists.length, taskIds: tasks.map(t => t.id),
    logs: tx.all("log").filter(l => deleted.has(l.taskId)).length,
    token: hex(sha256(JSON.stringify([
      tx.meta("workspace")!.workspaceId, lists.map(l => [l.id, l.name, l.deletedAt, l.updatedAt]),
      tasks.map(t => [t.id, t.listId, t.deletedAt, t.revision]), steps,
    ]))),
  };
}
export function checkPurge(tx: Tx, token: string) {
  const before = trashPreview(tx);
  if (before.token !== token) fail("回收站已变化，请刷新后重新确认。");
  if (!before.tasks && !before.projects) fail("回收站已经为空。");
}
export function purge(tx: Tx, token: string) {
  checkPurge(tx, token);
  const tasks = new Set(tx.all("task").filter(t => t.deletedAt).map(t => t.id));
  const lists = new Set(tx.all("list").filter(l => l.deletedAt && !l.isInbox).map(l => l.id));
  for (const kind of ["step", "today", "job", "log"] as const)
    for (const row of tx.all(kind)) if (tasks.has(row.taskId)) tx.del(kind, row.id);
  dropLinks(tx, lists);
  for (const id of tasks) {
    tx.put("gone", { id: "b:" + id });
    tx.del("task", id);
  }
  for (const t of tx.all("task")) {
    if (!lists.has(t.listId) && !(t.removedFrom && lists.has(t.removedFrom))) continue;
    save(tx, { ...t, listId: lists.has(t.listId) ? inboxId(tx) : t.listId, removedFrom: null });
  }
  for (const id of lists) tx.del("list", id);
}
