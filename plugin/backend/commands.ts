// The commands of the page. Those of the desktop app (src-tauri/src/lib.rs) keep their names. Time
// records, links and the activity record exist only here.
import type { Appearance, BootstrapInfo, RestoreProgress, StepPatch, TaskPatch } from "../../src/api";
import type { UserCalendar } from "../../src/lib/userCalendars";
import { bounds, readDays, workSince, type DayRecord } from "./activity";
import * as backups from "./backups";
import * as calendars from "./calendars";
import { fail } from "./error";
import * as linking from "./links";
import { languageOf, say } from "./messages";
import type { LinkRow, LogRow, Period, Prefs, PrefsRow, Running, Tx } from "./state";
import type { Store } from "./store";
import * as tasks from "./tasks";
import { isoNow, todayKey } from "./time";
import * as timing from "./timing";

const defaults: PrefsRow = {
  id: "prefs", theme: "sky", mode: "system", language: "system", hideNotificationTitles: false,
  pauseAway: true, island: true, record: true, plans: true,
};
export const prefs = (tx: Tx): PrefsRow => ({ ...defaults, ...tx.meta("prefs") });

export type TimingState = { running: Running | null; times: Record<string, number>; beat: number };
export type Days = {
  records: Record<string, DayRecord>; logs: timing.LogItem[]; links: linking.Links;
  /** By task: the days on which it was on the list of the day. */
  picked: Record<string, string[]>;
};
export type Settings = Pick<Prefs, "pauseAway" | "island" | "record" | "plans">;

/** Creates the library on first use. Safe to run from the page and the background script at once. */
export function ensureWorkspace(tx: Tx) {
  if (tx.meta("workspace")) return;
  const inboxId = crypto.randomUUID(), now = isoNow();
  tx.put("list", {
    id: inboxId, name: tasks.INBOX_NAME, color: "#315ACB", icon: "inbox", sortOrder: 0, isInbox: true,
    archivedAt: null, createdAt: now, updatedAt: now, deletedAt: null,
  });
  tx.put("meta", { id: "workspace", workspaceId: crypto.randomUUID(), inboxId });
}

/** Starts the timer on a task. What is being done now is part of today. */
export function begin(tx: Tx, taskId: string, began: number | null = null) {
  timing.startTiming(tx, taskId, Date.now(), began);
  tasks.dismissAlerts(tx, taskId);
  if (!tx.get("today", taskId + "|" + todayKey())?.selected) tasks.setToday(tx, taskId, true);
}

/** Since when the user has been at what they are doing now, as far as the activity record can tell. */
export async function workingSince(store: Store): Promise<number | null> {
  const today = todayKey(), record = (await readDays(store, today, today).catch((): Record<string, DayRecord> => ({})))[today];
  return record ? store.read(tx => workSince(record, linking.linksOn(linking.linksOf(tx), today))) : null;
}

export type Shell = {
  emit: (event: string, payload?: unknown) => void;
  notify: (body: string, sound: boolean) => Promise<void>;
  language: string;
};
type Args = Record<string, unknown>;

export function createCommands(store: Store, shell: Shell): Record<string, (args: Args) => Promise<unknown>> {
  let prepared: Promise<unknown> | undefined;
  const ready = () => (prepared ??= store.write(ensureWorkspace).catch(error => {
    prepared = undefined;
    throw error;
  }));
  const read = <A, T>(command: (tx: Tx, args: A) => T) => async (args: Args) => {
    await ready();
    return store.read(tx => command(tx, args as A));
  };
  const write = <A, T>(command: (tx: Tx, args: A) => T) => async (args: Args) => {
    await ready();
    const [result, moved] = await store.write(tx => {
      const before = timing.running(tx), result = command(tx, args as A);
      timing.endIfDone(tx);
      return [result, timing.running(tx) !== before] as const;
    });
    if (moved) shell.emit("timing-changed");
    return result;
  };
  /** Only a change made here plays the completion sound, not one that arrives from another window. */
  const edit = <A, T extends { completed: boolean }>(taskOf: (tx: Tx, args: A) => string, command: (tx: Tx, args: A) => T) =>
    async (args: Args) => {
      const [open, task] = await write((tx, a: A) => {
        const before = !tx.get("task", taskOf(tx, a))?.completedAt;
        return [before, command(tx, a)] as const;
      })(args);
      if (open && task.completed) shell.emit("local-task-completed");
      return task;
    };
  /** Changes time records or links, which the pages about time show. */
  const timer = <A, T>(command: (tx: Tx, args: A) => T) => async (args: Args) => {
    const result = await write(command)(args);
    shell.emit("timing-changed");
    return result;
  };
  const starter = <A,>(command: (tx: Tx, args: A, began: number | null) => void) => async (args: Args) => {
    await ready();
    const began = await workingSince(store);
    return timer((tx, a: A) => {
      command(tx, a, began);
      return timing.running(tx)?.earlier?.[0] ?? null;
    })(args);
  };
  const appearance = (tx: Tx): Appearance => {
    const { theme, mode, language, hideNotificationTitles } = prefs(tx);
    return { theme, mode, language, hideNotificationTitles, closeHintAcknowledged: true };
  };
  const setPrefs = <A>(change: (args: A) => Partial<PrefsRow>) => write((tx, args: A) => {
    tx.put("meta", { ...prefs(tx), ...change(args) });
    return appearance(tx);
  });
  /** What this page last saw. Saving replaces all calendars, so it must not start from an old copy. */
  let seen: string | undefined;
  type Id = { taskId: string };
  type ListId = { listId: string };

  return {
    recovery_status: async () => {
      try {
        await ready();
        return { ready: true, error: "", root: "" };
      } catch (error) {
        return { ready: false, error: error instanceof Error ? error.message : String(error), root: "" };
      }
    },
    bootstrap: read((tx): BootstrapInfo => ({
      workspaceId: tx.meta("workspace")!.workspaceId, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      today: todayKey(), inboxId: tasks.inboxId(tx), sqliteVersion: "", schemaVersion: 1, closeHintAcknowledged: true, dbPath: "",
    })),

    list_lists: read((tx, { includeArchived }: { includeArchived?: boolean }) => tasks.listLists(tx, !!includeArchived)),
    create_list: write((tx, { name, color }: { name: string; color?: string }) => tasks.createList(tx, name, color)),
    rename_list: write((tx, a: ListId & { name: string }) => tasks.renameList(tx, a.listId, a.name)),
    set_list_project: write((tx, a: ListId & { enabled: boolean }) => tasks.setListProject(tx, a.listId, a.enabled)),
    archive_list: write((tx, a: ListId & { archived: boolean }) => tasks.archiveList(tx, a.listId, a.archived)),
    edit_list: write((tx, a: ListId & { name: string; color: string; project: boolean }) =>
      tasks.editList(tx, a.listId, a.name, a.color, a.project)),
    remove_list: write((tx, a: ListId & { trash: boolean; expected: number }) => tasks.removeList(tx, a.listId, a.trash, a.expected)),
    deleted_lists: read(tx => tasks.deletedLists(tx)),
    restore_list: write((tx, a: ListId) => tasks.restoreList(tx, a.listId)),
    reorder_projects: write((tx, a: { ids: string[]; expectedIds: string[] }) => tasks.reorderProjects(tx, a.ids, a.expectedIds)),
    reorder_tasks: write((tx, a: ListId & { ids: string[]; expectedIds: string[] }) =>
      tasks.reorderTasks(tx, a.listId, a.ids, a.expectedIds)),

    query_tasks: read((tx, a: { view: string; listId?: string; search?: string }) => tasks.queryTasks(tx, a.view, a.listId, a.search)),
    task_snapshot: read(tx => tasks.taskSnapshot(tx)),
    left_over: read(tx => tasks.leftOver(tx)),
    task_summary: read((tx, a: Id) => tasks.taskSummary(tx, a.taskId)),
    project_steps: read((tx, a: ListId) => tasks.projectSteps(tx, a.listId)),
    search_task_ids: read((tx, a: { search: string }) => tasks.searchTaskIds(tx, a.search)),
    get_task: read((tx, a: Id) => tasks.getTask(tx, a.taskId)),
    create_task: write((tx, a: { title: string; listId?: string; inToday?: boolean; patch?: TaskPatch }) =>
      tasks.createTask(tx, a.title, a.listId, a.inToday, a.patch)),
    patch_task: edit((_, a: Id & { patch: TaskPatch }) => a.taskId, (tx, a) => tasks.patchTask(tx, a.taskId, a.patch)),
    complete_task: async args => {
      const [changed, generated] = await write((tx, a: Id) => {
        const open = !tasks.getTask(tx, a.taskId).completed;
        return [open, tasks.completeTask(tx, a.taskId)] as const;
      })(args);
      if (changed) shell.emit("local-task-completed");
      return generated;
    },
    reopen_task: write((tx, a: Id) => tasks.reopenTask(tx, a.taskId)),
    delete_task: write((tx, a: Id) => tasks.deleteTask(tx, a.taskId)),
    restore_task: write((tx, a: Id) => tasks.restoreTask(tx, a.taskId)),
    add_step: write((tx, a: Id & { title: string }) => tasks.addStep(tx, a.taskId, a.title)),
    toggle_step: edit((tx, a: { stepId: string }) => tasks.taskOfStep(tx, a.stepId), (tx, a) => tasks.toggleStep(tx, a.stepId)),
    edit_step: edit((tx, a: { stepId: string; patch: StepPatch }) => tasks.taskOfStep(tx, a.stepId),
      (tx, a) => tasks.editStep(tx, a.stepId, a.patch)),

    alerts: read(tx => tasks.alerts(tx)),
    snooze_alert: write((tx, a: { id: string }) => tasks.snoozeAlert(tx, a.id)),
    dismiss_alert: write((tx, a: { id: string }) => tasks.dismissAlert(tx, a.id)),

    trash_preview: read(tx => tasks.trashPreview(tx)),
    empty_trash: async args => {
      await read((tx, a: { token: string }) => tasks.checkPurge(tx, a.token))(args);
      const saved = await backups.createBackup(store, "event").catch(() => fail("清空前备份失败，未删除任何内容。"));
      await timer((tx, a: { token: string }) => tasks.purge(tx, a.token))(args);
      return saved;
    },

    get_calendars: read(tx => {
      const all = calendars.getCalendars(tx);
      seen = JSON.stringify(all);
      return all;
    }),
    save_calendars: async args => {
      try {
        seen = await write((tx, a: { calendars: UserCalendar[] }) => {
          if (seen !== undefined && JSON.stringify(calendars.getCalendars(tx)) !== seen)
            fail("日历已在另一个窗口中更改，请核对后重新保存。");
          calendars.saveCalendars(tx, a.calendars);
          return JSON.stringify(calendars.getCalendars(tx));
        })(args);
      } catch (error) {
        shell.emit("calendars-changed");
        throw error;
      }
    },

    get_appearance: read(appearance),
    set_appearance: setPrefs(({ theme, mode }: { theme: string; mode: string }) => ({ theme, mode })),
    set_language: setPrefs(({ language }: { language: string }) =>
      ["system", "zh", "en", "ja"].includes(language) ? { language } : fail("不支持的语言")),
    set_hide_notification_titles: setPrefs(({ hide }: { hide: boolean }) => ({ hideNotificationTitles: hide })),

    timing_state: read((tx): TimingState => ({
      running: timing.running(tx), times: timing.timeByTask(tx), beat: tx.meta("beat")?.at ?? 0,
    })),
    /** Both return since when the user could count, if they forgot to press the button. */
    timing_start: starter((tx, a: Id, began) => begin(tx, a.taskId, began)),
    timing_toggle: starter((tx, _: object, began) => timing.toggleTiming(tx, Date.now(), began)),
    timing_earlier: timer(tx => timing.countEarlier(tx)),
    timing_remind: timer((tx, a: { minutes: number }) => timing.remindAfter(tx, a.minutes)),
    timing_stop: timer(tx => timing.stopTiming(tx)),
    // The background script normally does this. The page does when that script has stopped
    timing_tick: async args => {
      const [reached, title, lang] = await timer(tx => {
        const reached = timing.settleTiming(tx);
        timing.beatTiming(tx);
        return [reached, prefs(tx).hideNotificationTitles ? "" : reached?.title ?? "", languageOf(tx, shell.language)] as const;
      })(args);
      if (reached) await shell.notify(say[reached.estimate ? "estimated" : "reached"](lang, title, reached.minutes), true);
    },

    task_logs: read((tx, a: Id) => tx.all("log").filter(log => log.taskId === a.taskId).sort((x, y) => y.spans[0][0] - x.spans[0][0])),
    log_add: timer((tx, a: Id & { from: number; until: number }) => timing.addLog(tx, a.taskId, a.from, a.until)),
    /** Work that was not planned: a task that is already finished, with the time it took. */
    log_new: timer((tx, a: { title: string; listId?: string; from: number; until: number }) => {
      const { id } = tasks.createTask(tx, a.title, a.listId, todayKey(a.until * 1000) === todayKey());
      const log = timing.addLog(tx, id, a.from, a.until);
      timing.finishedAt(tx, id, a.until);
      return log;
    }),
    log_move: timer((tx, a: Id & { id: string }) => timing.moveLog(tx, a.id, a.taskId)),
    log_remove: timer((tx, a: { id: string }) => timing.removeLog(tx, a.id)),
    log_restore: timer((tx, a: { log: LogRow }) => timing.restoreLog(tx, a.log)),

    links: read(tx => linking.linksOf(tx)),
    set_link: timer((tx, a: { source: string; listId: string | null; from?: string | null; until?: string | null; instead?: Pick<Period, "from" | "until"> }) =>
      linking.setLink(tx, a.source, a.listId, a, a.instead)),
    restore_link: timer((tx, a: { link: LinkRow }) => linking.restoreLink(tx, a.link)),
    days: async (args): Promise<Days> => {
      const { from, until } = args as { from: string; until: string };
      await ready();
      const known = await store.read(tx => ({
        logs: timing.logsBetween(tx, bounds(from)[0], bounds(until)[1]), links: linking.linksOf(tx), picked: tasks.pickedDays(tx, from, until),
      }));
      return { ...known, records: await readDays(store, from, until) };
    },
    clear_activity: async args => {
      // The background script keeps today's record in memory. It sees this and drops it
      await timer(tx => tx.put("meta", { id: "cleared", at: Date.now() }))(args);
      await store.execute("DELETE FROM activity");
      shell.emit("timing-changed");
    },
    settings: read((tx): Settings => {
      const { pauseAway, island, record, plans } = prefs(tx);
      return { pauseAway, island, record, plans };
    }),
    change_settings: write((tx, a: { change: Partial<Settings> }) => {
      const { pauseAway, island, record, plans } = { ...prefs(tx), ...a.change };
      tx.put("meta", { ...prefs(tx), pauseAway: !!pauseAway, island: !!island, record: !!record, plans: !!plans });
    }),

    list_backups: async () => { await ready(); return backups.listBackups(store); },
    create_backup: async () => { await ready(); return backups.createBackup(store, "manual"); },
    delete_backup: async args => backups.deleteBackup(store, (args as { path: string }).path),
    restore_backup_isolated: async args => backups.previewBackup(store, (args as { backupPath: string }).backupPath),
    restore_backup: async args => {
      const a = args as { backupPath: string; token: string };
      return backups.restoreBackup(store, a.backupPath, a.token,
        (stage: RestoreProgress) => shell.emit("restore-progress", stage));
    },
    export_data: async args => { await ready(); return backups.exportData(store, (args as { path?: string }).path); },
    import_data: async args => { await ready(); return backups.importData(store, (args as { text: string }).text); },
  };
}
