// Everything the plugin stores is a small JSON row, grouped by kind. Commands read and change rows
// through a Tx; the store writes all rows a Tx changed in one step, or none of them.
export type ListRow = {
  id: string; name: string; color: string; icon: "inbox" | "list" | "project"; sortOrder: number; isInbox: boolean;
  archivedAt: string | null; createdAt: string; updatedAt: string; deletedAt: string | null;
};
export type Plan = {
  planStart: string | null; planEnd: string | null; planFrom: string | null; planUntil: string | null;
};
export type TaskData = Plan & {
  id: string; listId: string; title: string; importance: number; description: string; notes: string;
  sortOrder: number; progress: number; progressBefore: number | null; completedAt: string | null;
  createdAt: string; updatedAt: string; deletedAt: string | null; revision: number;
  dueDate: string | null; dueTime: string | null; remindAt: string | null; advance: number; repeatRule: string;
  previousId: string | null; removedFrom: string | null;
  /** Minutes the user thinks it takes. */
  estimate: number | null;
  /** Remind once, at the next: `app:WeChat`, `category:chat`, or `back` for the return to the computer. */
  cue: string | null;
};
export type StepData = Plan & {
  id: string; taskId: string; title: string; progress: number; saved: number | null; weight: number | null;
  sortOrder: number;
};
export type TodayRow = { id: string; taskId: string; date: string; selected: boolean };
export type JobStatus = "pending" | "claimed" | "sent" | "failed" | "missed";
export type JobRow = { id: string; taskId: string; title: string; fireAt: string; status: JobStatus; createdAt: string };
/** A stretch of time, in whole seconds since 1970. */
export type Span = [from: number, until: number];
/** Time spent on a task. The title and the project are those of when it was saved: they are used
 * once the task itself is gone. */
export type LogRow = { id: string; taskId: string; title: string; listId: string; spans: Span[]; by: "timer" | "hand" };
/** Days that count for a project, both ends included. null: no limit. */
export type Period = { listId: string; from: string | null; until: string | null };
/** The project that the time in something belongs to, sorted and without overlaps. The id says in what:
 * `app:Code`, `category:code`, `site:github.com`, or `title:thesis` for windows with that in their title. */
export type LinkRow = { id: string; periods: Period[] };
export type CalendarRow = { id: string; name: string; color: string; visible: boolean; order: number };
export type EventRow = {
  id: string; calendarId: string; eventId: string; order: number;
  date: string; name: string; kind: string; repeat: string;
};
/** Ids removed for good, so that a late retry cannot bring them back. */
export type GoneRow = { id: string };

export type WorkspaceRow = { id: "workspace"; workspaceId: string; inboxId: string };
export type Prefs = {
  theme: string; mode: string; language: string; hideNotificationTitles: boolean;
  /** Pause the timer while the user is away from the computer. */
  pauseAway: boolean;
  island: boolean;
  /** Keep which app was in front, for the timeline and for projects. */
  record: boolean;
  /** Offer a task on the island when its planned time begins. */
  plans: boolean;
};
export type PrefsRow = { id: "prefs" } & Prefs;
export type Running = {
  uid: string; taskId: string; title: string; listId: string;
  /** Finished stretches. The current one started at `since`, which is null while paused. */
  spans: Span[]; since: number | null;
  pausedAt: number; away: boolean;
  /** Tell the user after this many minutes. 0: do not. */
  remind: number; reminded: boolean;
  /** The same work went on before the user pressed start. They may count it as well. */
  earlier?: Span | null;
};
export type TimingRow = { id: "timing"; running: Running | null };
/** Last time the background script saw the timer running. Not worth a refresh of the page. */
export type BeatRow = { id: "beat"; at: number };
/** The user deleted the activity record at this time. */
export type ClearedRow = { id: "cleared"; at: number };
export type MetaRow = WorkspaceRow | PrefsRow | TimingRow | BeatRow | ClearedRow;

export type Rows = {
  meta: MetaRow; list: ListRow; task: TaskData; step: StepData; today: TodayRow; job: JobRow;
  log: LogRow; link: LinkRow; calendar: CalendarRow; event: EventRow; gone: GoneRow;
};
export type Kind = keyof Rows;
export const kinds: Kind[] = ["meta", "list", "task", "step", "today", "job", "log", "link", "calendar", "event", "gone"];
export type Tables = { [K in Kind]: Map<string, Rows[K]> };
export type Change = { kind: Kind; id: string; row: Rows[Kind] | null };

/** A row an older version wrote, as this one writes it. */
export function upgrade(kind: string, row: unknown): unknown {
  if (!row || typeof row !== "object") return row;
  if (kind === "task" && !("estimate" in row)) return { ...row, estimate: null, cue: null };
  // Until 0.2.0 a link had no days: it counted for all of them
  if (kind === "link" && "listId" in row) return { id: (row as { id?: unknown }).id, periods: [{ listId: row.listId, from: null, until: null }] };
  return row;
}

export function emptyTables(): Tables {
  return Object.fromEntries(kinds.map(kind => [kind, new Map()])) as unknown as Tables;
}

export class Tx {
  private readonly base: Tables;
  private readonly edits = emptyTables() as { [K in Kind]: Map<string, Rows[K] | null> };
  constructor(base: Tables) { this.base = base; }

  get<K extends Kind>(kind: K, id: string): Rows[K] | undefined {
    const edit = this.edits[kind].get(id);
    return edit === undefined ? this.base[kind].get(id) : edit ?? undefined;
  }
  meta<Id extends MetaRow["id"]>(id: Id) {
    return this.get("meta", id) as Extract<MetaRow, { id: Id }> | undefined;
  }
  /** Rows are never edited in place: put a changed copy. */
  put<K extends Kind>(kind: K, row: Rows[K]) {
    this.edits[kind].set(row.id, row);
  }
  del(kind: Kind, id: string) {
    if (this.base[kind].has(id)) this.edits[kind].set(id, null);
    else this.edits[kind].delete(id);
  }
  all<K extends Kind>(kind: K): Rows[K][] {
    const edits = this.edits[kind];
    if (!edits.size) return [...this.base[kind].values()];
    const rows: Rows[K][] = [];
    for (const [id, row] of this.base[kind]) if (!edits.has(id)) rows.push(row);
    for (const row of edits.values()) if (row) rows.push(row);
    return rows;
  }
  changes(): Change[] {
    const changes: Change[] = [];
    for (const kind of kinds) {
      for (const [id, row] of this.edits[kind]) {
        const before = this.base[kind].get(id);
        if (row && before && JSON.stringify(row) === JSON.stringify(before)) continue;
        changes.push({ kind, id, row });
      }
    }
    return changes;
  }
}
