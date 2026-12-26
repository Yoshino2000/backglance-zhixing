// The tasks and everything that changes them, for all pages. The order of edits, undo and the
// handling of failures are those of the desktop app (Workspace in src/App.tsx).
import { listen } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import * as api from "../../src/api";
import type { ListItem, TaskDetail, TaskPatch, TaskRow } from "../../src/api";
import type { NewTask } from "../../src/Editor";
import { playCompletion, readPreference, setPreference } from "../../src/feedback";
import { iso } from "../../src/lib/dates";
import { belongsToToday, scheduleOf, scheduleUndo } from "../../src/lib/edits";
import { WorkspaceSession, type Snapshot } from "../../src/lib/recovery";
import { setLocale, tr } from "../../src/locale";
import { I, IconBtn } from "../../src/ui";

/** `offer`: the action is something new, not the way back. */
export type Message = { text: string; action?: () => void; button?: string; error?: boolean; offer?: boolean };
export type Library = ReturnType<typeof useLibraryState>;
const LibraryContext = createContext<Library | null>(null);
export const LibraryProvider = LibraryContext.Provider;
export const useLibrary = () => useContext(LibraryContext)!;

const SCHEDULE = ["planStart", "planEnd", "planFrom", "planUntil", "dueDate", "dueTime", "advance", "remindAt", "repeatRule"];

export function useLibraryState(data: Snapshot, opened: boolean, publish: (next: Snapshot) => void) {
  const [session] = useState(() => new WorkspaceSession());
  const current = useRef(data);
  function accept(next: Snapshot) {
    if (next.appearance.language) setLocale(next.appearance.language);
    current.current = next;
    publish(next);
  }
  const refresh = () => session.refresh(accept);
  const refreshTask = (id: string) => session.refreshTask(id, () => current.current, accept);

  const [messages, setMessages] = useState<Message[]>(() => opened ? [{ text: tr("已打开资料库") }] : []);
  const message = messages[0] as Message | undefined;
  function say(next?: Message) {
    setMessages(old => next ? [next, ...old.filter(m => m.action && !m.error && !m.offer)].slice(0, 8) : old.filter(m => m !== message));
  }
  const notify = (text: string, undo?: () => void) => say({ text, action: undo, button: tr("撤销") });
  const failed = (e: unknown, again?: () => void) => say({ text: tr(String(e)), error: true, action: again, button: tr("重试") });
  const refreshSafe = () => void refresh().catch(e => failed(e, refreshSafe));
  function undo() {
    const last = messages.find(m => !m.offer);
    if (last?.error || !last?.action) return;
    setMessages(old => old.filter(m => m !== last));
    last.action();
  }
  useEffect(() => {
    if (!message || message.error) return;
    const id = setTimeout(() => say(undefined), message.offer ? 20_000 : message.action ? 10_000 : 4200);
    return () => clearTimeout(id);
  }, [message]);

  async function run(fn: () => Promise<unknown>, text?: string, rowId?: string): Promise<boolean> {
    try {
      await fn();
    } catch (e) {
      failed(e, () => void run(fn, text, rowId));
      return false;
    }
    if (text) notify(text);
    try {
      if (rowId) await refreshTask(rowId);
      else await refresh();
    } catch (e) {
      failed(e, refreshSafe);
    }
    return true;
  }

  const updates = useRef(Promise.resolve());
  function patch(id: string, p: TaskPatch, undoable = true) {
    updates.current = updates.current.then(async () => {
      if (!SCHEDULE.some(key => key in p)) {
        await run(() => api.patchTask(id, p), undefined, id);
        return;
      }
      try {
        // Read the value before the edit inside this queue, not from an older render
        const task = undoable ? await api.getTask(id) : undefined, before = task && scheduleOf(task);
        const saved = await api.patchTask(id, before ? { ...p, expectedSchedule: before } : p);
        const restore = before && scheduleUndo(before, saved);
        // A task that moves to another day may leave the list of today, or join it
        const today = task && saved.inToday !== task.inToday ? { inToday: task.inToday } : {};
        if (restore) notify(tr("时间已更新"), () => patch(id, { ...restore, ...today }, false));
      } catch (e) {
        // An old undo must not run again after a refresh
        failed(e);
      }
      await refreshTask(id).catch(e => failed(e, refreshSafe));
    });
  }
  /** One change to several tasks. The other way round, it is the undo. */
  function patchAll(ids: string[], p: TaskPatch, back: TaskPatch, text: string) {
    updates.current = updates.current.then(async () => {
      const set = (p: TaskPatch) => run(async () => { for (const id of ids) await api.patchTask(id, p); });
      if (await set(p)) notify(text, () => { updates.current = updates.current.then(async () => { await set(back); }); });
    });
  }
  function saveNotes(id: string, p: TaskPatch) {
    const write = updates.current.then(() => api.patchTask(id, p));
    updates.current = write.then(() => refreshTask(id).catch(e => failed(e, refreshSafe)), () => {
      failed(tr("备注草稿未保存，请重新打开任务核对。"));
      refreshSafe();
    });
    return write;
  }
  function editSteps(edit: () => Promise<TaskDetail>) {
    const saved = updates.current.then(async () => {
      let task: TaskDetail;
      try {
        task = await edit();
      } catch (e) {
        failed(e, () => void editSteps(edit));
        return false;
      }
      await refreshTask(task.id).catch(e => failed(e, refreshSafe));
      return true;
    });
    updates.current = saved.then(() => {});
    return saved;
  }
  async function reorderTasks(listId: string, ids: string[], previous: string[]) {
    await updates.current;
    try {
      await api.reorderTasks(listId, ids, previous);
      await refresh();
      notify(tr("任务顺序已更新"), () => void run(() => api.reorderTasks(listId, previous, ids)));
    } catch (e) {
      failed(e, refreshSafe);
      refreshSafe();
    }
  }

  const completing = useRef(new Map<string, boolean>());
  const [previews, preview] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [selected, select] = useState("");
  function complete(id: string, done: boolean) {
    if (completing.current.has(id)) return;
    completing.current.set(id, done);
    preview(new Map(completing.current));
    const settle = () => {
      completing.current.delete(id);
      preview(new Map(completing.current));
    };
    updates.current = updates.current.then(async () => {
      let generated = false;
      try {
        if (done) {
          generated = await api.completeTask(id);
          select(now => now === id ? "" : now);
        } else await api.reopenTask(id);
      } catch (e) {
        settle();
        failed(e, () => complete(id, done));
        return;
      }
      // Offer undo only when it can be accepted. A failed read must never repeat a write that went through
      let problem: unknown;
      await refresh().catch(e => { problem = e; });
      settle();
      if (!done) notify(tr("已重新打开"));
      else if (generated) notify(tr("已完成，已生成下一期"));
      else notify(tr("任务已完成"), () => complete(id, false));
      if (problem) failed(problem, refreshSafe);
    });
  }
  const lastCheck = useRef<{ at: number; x: number; y: number } | null>(null);
  /** After a row disappears, the next one may get the second half of a double click. */
  function guard(e: MouseEvent) {
    if (!e.detail || !(e.target instanceof Element) || !e.target.closest("button.check, .z-alert button")) return;
    const previous = lastCheck.current;
    lastCheck.current = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    if (previous && e.timeStamp - previous.at < 350 && Math.hypot(previous.x - e.clientX, previous.y - e.clientY) < 6) {
      e.stopPropagation();
      e.preventDefault();
    }
  }
  function remove(id: string) {
    // Leaving a field can add its last edit to the queue just before the click on Delete
    updates.current = updates.current.then(async () => {
      if (await run(() => api.deleteTask(id))) {
        select(now => now === id ? "" : now);
        notify(tr("已移至回收站"), () => void run(() => api.restoreTask(id), tr("已恢复")));
      }
    });
  }

  const { boot } = data, inbox = boot.inboxId, today = boot.today;
  /** `into`: the page the task is added on. */
  const creator = (into: { today?: boolean; important?: boolean; planned?: boolean }): NewTask => async (title, listId, p) => {
    const change = { ...p };
    if (into.important) change.importance = 2;
    if (into.planned && !change.repeatRule && !change.planStart && !change.dueDate && !change.remindAt)
      change.planStart = change.planEnd = today;
    const inToday = belongsToToday(change, !!into.today, today);
    delete change.inToday;
    const ok = await run(() => api.createTask(title, listId || inbox, inToday, change));
    if (ok && into.today && !inToday) notify(tr("任务已添加，日期不在今天"));
    return ok;
  };

  const handler = useRef<(event: string) => void>(() => {});
  handler.current = event => {
    if (session.switching) return;
    if (event === "local-task-completed") return playCompletion();
    if (event === "reminder-error") failed(tr("有一条提醒未能发送，请在右上角的提醒里查看。"));
    refreshSafe();
  };
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const off = ["local-task-completed", "reminder-error", "app-refresh"].map(event => listen(event, () => handler.current(event)));
    const timer = setInterval(() => {
      if (iso() !== today) handler.current("day");
      else setMinute(Math.floor(Date.now() / 60_000));
    }, 15_000);
    const resume = () => { if (!document.hidden) handler.current("resume"); };
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      off.forEach(p => void p.then(stop => stop()));
    };
  }, [today]);

  const [recognition, recognize] = useState(() => readPreference("taskRecognition"));
  const { language } = data.appearance;
  const shown = useMemo(() => {
    const lists: ListItem[] = data.lists.filter(l => !l.archived)
      .map(l => l.isInbox ? { ...l, name: tr("无项目") } : { ...l, isProject: true });
    const known = new Set(lists.map(l => l.id));
    const label = (t: TaskRow) => t.listId === inbox ? { ...t, listName: "" } : t;
    const open = data.open.filter(t => known.has(t.listId)).map(label), done = data.done.filter(t => known.has(t.listId)).map(label);
    return {
      lists, open, done, all: [...open, ...done], trash: data.trash.map(label),
      /** Everything that was finished, in projects that are archived now as well. */
      past: data.done.map(label),
      projects: lists.filter(l => !l.isInbox), archived: data.lists.filter(l => l.archived && !l.isInbox),
      /** Every project a time record can belong to, archived ones as well. */
      places: new Map(data.lists.map(l => [l.id, l.isInbox ? { ...l, name: tr("无项目") } : l])),
    };
  }, [data.lists, data.open, data.done, data.trash, inbox, language]);

  return {
    ...shown, data, inbox, today, minute, recognition, session, updates, previews, selected, select, message, messages,
    say, notify, failed, undo, run, refresh, refreshSafe, patch, patchAll, saveNotes, editSteps, reorderTasks, complete, remove, guard, creator,
    /** Whether dates are read from the text of a new task. */
    setRecognition(on: boolean) { setPreference("taskRecognition", on); recognize(on); },
    toggle: (t: { id: string; completed: boolean }) => complete(t.id, !t.completed),
    restore: (id: string) => void run(() => api.restoreTask(id), tr("任务已恢复")),
  };
}

export function Toast() {
  const { message, say, undo } = useLibrary();
  return message ? <div className="toast" role="status">
    <I name={message.error ? "CircleAlert" : "CircleCheck"} size={16} />
    <span>{message.text}</span>
    {message.action && <button type="button" onClick={() => {
      if (!message.error && !message.offer) return undo();
      say(undefined);
      message.action?.();
    }}>{message.button}</button>}
    <IconBtn label={tr("关闭提示")} name="X" size={14} onClick={() => say(undefined)} />
  </div> : null;
}
