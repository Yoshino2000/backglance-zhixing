// Snapshots of the task library, kept in their own tables of the plugin's database. They undo a
// mistake; a copy outside Backglance is made with exportData.
import type { BackupInfo, RestorePreview, RestoreProgress } from "../../src/api";
import { checkCalendars, getCalendars } from "./calendars";
import { AppError, fail } from "./error";
import { hex, sha256 } from "./hash";
import { emptyTables, Tx, upgrade, type Kind, type Rows, type WorkspaceRow } from "./state";
import type { Store } from "./store";
import { day, isoNow, todayKey, weekStart } from "./time";

const FORMAT = "zhixing-backglance";
/** 2: links have days, and tasks an estimate and an occasion to be reminded of. */
const VERSION = 2;
const PART = 200_000;
const MAX_BYTES = 64 * 1024 * 1024;
const KEEP: Record<string, number> = { daily: 7, weekly: 4, event: 7, restore: 5 };
const CHANGED = "备份或本机数据已变化，请重新预览。";
const BAD = "这不是知行插件导出的数据，或文件已损坏。";
/** Settings, the running timer and the activity record are not part of a snapshot. */
const saved = ["list", "task", "step", "today", "job", "log", "link", "calendar", "event", "gone"] as const satisfies Kind[];
type Saved = (typeof saved)[number];
type Dump = { format: string; version: number; createdAt: string; workspace: WorkspaceRow; tables: { [K in Saved]: Rows[K][] } };
type Row = { id: string; kind: string; at: string; tasks: number; trash: number; lists: number; hash: string; bytes: number; parts: number };

function dump(store: Store): Dump {
  return {
    format: FORMAT, version: VERSION, createdAt: isoNow(), workspace: new Tx(store.tables).meta("workspace")!,
    tables: Object.fromEntries(saved.map(kind => [kind, [...store.tables[kind].values()]])) as Dump["tables"],
  };
}

async function stream(bytes: Uint8Array, through: CompressionStream | DecompressionStream) {
  const body = new Blob([bytes as BlobPart]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(body).arrayBuffer());
}
function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
async function encode(text: string): Promise<string> {
  return toBase64(await stream(new TextEncoder().encode(text), new CompressionStream("gzip")));
}
async function decode(text: string): Promise<string> {
  const bytes = Uint8Array.from(atob(text), c => c.charCodeAt(0));
  return new TextDecoder().decode(await stream(bytes, new DecompressionStream("gzip")));
}

const s = (v: unknown) => typeof v === "string";
const sn = (v: unknown) => v === null || typeof v === "string";
const n = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const nn = (v: unknown) => v === null || n(v);
const b = (v: unknown) => typeof v === "boolean";
const plan = { planStart: sn, planEnd: sn, planFrom: sn, planUntil: sn };
const shapes: { [K in Saved]: Record<keyof Rows[K], (v: unknown) => boolean> } = {
  list: { id: s, name: s, color: s, icon: s, sortOrder: n, isInbox: b, archivedAt: sn, createdAt: s, updatedAt: s, deletedAt: sn },
  task: {
    id: s, listId: s, title: s, importance: n, description: s, notes: s, sortOrder: n, progress: n, progressBefore: nn,
    completedAt: sn, createdAt: s, updatedAt: s, deletedAt: sn, revision: n, dueDate: sn, dueTime: sn, remindAt: sn,
    advance: n, repeatRule: s, previousId: sn, removedFrom: sn, estimate: nn, cue: sn, ...plan,
  },
  step: { id: s, taskId: s, title: s, progress: n, saved: nn, weight: nn, sortOrder: n, ...plan },
  today: { id: s, taskId: s, date: s, selected: b },
  job: { id: s, taskId: s, title: s, fireAt: s, status: s, createdAt: s },
  log: {
    id: s, taskId: s, title: s, listId: s, by: v => v === "timer" || v === "hand",
    spans: v => Array.isArray(v) && v.length > 0 && v.every(x => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger) && x[0] < x[1]),
  },
  link: {
    id: s, periods: v => Array.isArray(v) && v.length > 0 && v.every(p => p && typeof p === "object" && s(p.listId) && sn(p.from) && sn(p.until)),
  },
  calendar: { id: s, name: s, color: s, visible: b, order: n },
  event: { id: s, calendarId: s, eventId: s, order: n, date: s, name: s, kind: s, repeat: s },
  gone: { id: s },
};

/** Checks data that may come from a file, down to the type of every field and every reference. */
export function parseDump(text: string): Dump {
  let data: Dump;
  try { data = JSON.parse(text); } catch { return fail(BAD); }
  if (data?.format !== FORMAT || !data.tables || !s(data.createdAt) || !s(data.workspace?.workspaceId)) fail(BAD);
  if (!(data.version >= 1 && data.version <= VERSION)) fail("资料库版本较新，请使用更新的知行打开。");
  data.version = VERSION;
  // Files of version 0.1.0 have neither
  data.tables.log ??= [];
  data.tables.link ??= [];
  const ids = {} as Record<Saved, Set<string>>;
  for (const kind of saved) {
    const shape = Object.entries(shapes[kind]);
    if (!Array.isArray(data.tables[kind])) fail(BAD);
    const rows = (data.tables[kind] as unknown[]).map(row => upgrade(kind, row)) as Record<string, unknown>[];
    (data.tables as Record<Saved, unknown>)[kind] = rows;
    ids[kind] = new Set();
    for (const row of rows) {
      if (!row || typeof row !== "object" || !shape.every(([key, ok]) => ok(row[key])) || ids[kind].has(row.id as string)) fail(BAD);
      ids[kind].add(row.id as string);
    }
  }
  const { list, task, step, today, job, link, event } = data.tables;
  const inbox = list.find(l => l.id === data.workspace.inboxId);
  if (!inbox?.isInbox || inbox.deletedAt || !task.every(t => ids.list.has(t.listId))
    || ![...step, ...today, ...job].every(row => ids.task.has(row.taskId)) || !link.every(l => l.periods.every(p => ids.list.has(p.listId)))
    || !event.every(e => ids.calendar.has(e.calendarId))) fail(BAD);
  const tables = emptyTables();
  for (const kind of ["calendar", "event"] as const)
    for (const row of data.tables[kind]) (tables[kind] as Map<string, unknown>).set(row.id, row);
  checkCalendars(getCalendars(new Tx(tables)));
  return data;
}

const counts = (d: Dump) => ({
  tasks: d.tables.task.filter(t => !t.deletedAt).length, trash: d.tables.task.filter(t => t.deletedAt).length,
  lists: d.tables.list.filter(l => !l.deletedAt).length,
});
const info = (r: Row): BackupInfo => ({
  path: r.id, kind: r.kind, createdAt: r.at, taskCount: r.tasks, trashCount: r.trash, listCount: r.lists, schemaVersion: 1,
});

const all = (store: Store) => store.query<Row>("SELECT * FROM backups ORDER BY at DESC, id DESC");
export const listBackups = async (store: Store) => (await all(store)).map(info);

async function write(store: Store, kind: string, data: Dump, at = isoNow()): Promise<BackupInfo> {
  const text = await encode(JSON.stringify(data));
  const before = await all(store);
  const fixed = before.filter(r => !(r.kind in KEEP)).reduce((total, r) => total + r.bytes, 0);
  if (fixed + text.length > MAX_BYTES) fail("备份已占满 64 MB，请先删除不需要的备份。");
  const id = `${kind}-${at.replace(/[-:.]/g, "")}-${crypto.randomUUID().slice(0, 8)}`;
  const parts = Math.ceil(text.length / PART);
  for (let part = 0; part < parts; part++) {
    await store.execute("INSERT INTO backup_parts(id, part, at, data) VALUES (?, ?, ?, ?)",
      [id, part, Date.now(), text.slice(part * PART, (part + 1) * PART)]);
  }
  const c = counts(data);
  const row: Row = { id, kind, at, ...c, hash: hex(sha256(text)), bytes: text.length, parts };
  // The backup exists once this row does
  await store.execute(`INSERT INTO backups(id, kind, at, tasks, trash, lists, hash, bytes, parts)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, kind, at, c.tasks, c.trash, c.lists, row.hash, row.bytes, parts]);

  const automatic = before.filter(r => r.kind in KEEP);
  const old = new Set(automatic.filter(r => r.kind === kind).slice(KEEP[kind] - 1));
  let total = row.bytes + fixed + automatic.reduce((sum, r) => sum + (old.has(r) ? 0 : r.bytes), 0);
  for (const r of automatic.slice().reverse()) {
    if (total <= MAX_BYTES || old.has(r)) continue;
    old.add(r);
    total -= r.bytes;
  }
  for (const r of old) await deleteBackup(store, r.id);
  return info(row);
}
export async function createBackup(store: Store, kind: string): Promise<BackupInfo> {
  await store.pull();
  return write(store, kind, dump(store));
}
export async function deleteBackup(store: Store, id: string) {
  await store.execute("DELETE FROM backups WHERE id = ?", [id]);
  await store.execute("DELETE FROM backup_parts WHERE id = ?", [id]);
}

/** One backup a day and one a week, once there is something to keep. */
export async function periodicBackup(store: Store, now = Date.now()) {
  await store.pull();
  if (!store.tables.task.size && !store.tables.calendar.size && store.tables.list.size <= 1) return;
  const today = day(todayKey(now)), rows = await all(store);
  const days = (kind: string) => rows.filter(r => r.kind === kind).map(r => day(todayKey(Date.parse(r.at))));
  if (!days("daily").includes(today)) await createBackup(store, "daily");
  if (!days("weekly").some(d => weekStart(d) === weekStart(today))) await createBackup(store, "weekly");
}

async function read(store: Store, id: string): Promise<{ row: Row; data: Dump; text: string }> {
  const [row] = await store.query<Row>("SELECT * FROM backups WHERE id = ?", [id]);
  if (!row) return fail("请选择本机备份列表中的文件。");
  let packed = "";
  for (let part = 0; part < row.parts; part++) {
    const [piece] = await store.query<{ data: string }>("SELECT data FROM backup_parts WHERE id = ? AND part = ?", [id, part]);
    packed += piece?.data ?? "";
  }
  if (hex(sha256(packed)) !== row.hash) fail("备份完整性检查失败。");
  const text = await decode(packed);
  return { row, data: parseDump(text), text };
}
const token = (store: Store, row: Row) => `${new Tx(store.tables).meta("workspace")!.workspaceId}:${store.rev}:${row.hash}`;

export async function previewBackup(store: Store, id: string): Promise<RestorePreview> {
  const { row, data } = await read(store, id);
  await store.pull();
  return {
    backupPath: id, token: token(store, row), taskCount: row.tasks, trashCount: row.trash, listCount: row.lists,
    titles: data.tables.task.filter(t => !t.deletedAt).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).slice(0, 20).map(t => t.title),
  };
}

export async function restoreBackup(store: Store, id: string, expected: string, progress: (stage: RestoreProgress) => void) {
  progress("checking");
  const { row, data } = await read(store, id);
  await store.pull();
  const check = () => {
    if (token(store, row) !== expected || [...store.tables.job.values()].some(j => j.status === "claimed")) fail(CHANGED);
  };
  check();
  progress("saving");
  try { await createBackup(store, "restore"); }
  catch (error) { throw new AppError("恢复前备份失败，未切换资料库。" + (error instanceof AppError ? error.message : "")); }
  progress("switching");
  const workspaceId = crypto.randomUUID(), now = isoNow();
  await store.write(tx => {
    check();
    for (const kind of saved) {
      const keep = new Set<string>();
      for (const item of data.tables[kind]) {
        keep.add(item.id);
        tx.put(kind, item);
      }
      for (const old of tx.all(kind)) if (!keep.has(old.id)) tx.del(kind, old.id);
    }
    // Old notifications belong in the reminder centre. Do not show them a second time
    for (const job of tx.all("job"))
      if (job.status === "claimed" || (job.status === "pending" && job.fireAt <= now)) tx.put("job", { ...job, status: "missed" });
    tx.put("meta", { id: "workspace", workspaceId, inboxId: data.workspace.inboxId });
    tx.put("meta", { id: "timing", running: null });
  });
  return workspaceId;
}

export async function exportData(store: Store, id?: string): Promise<string> {
  if (id) return (await read(store, id)).text;
  await store.pull();
  return JSON.stringify(dump(store));
}
/** Puts a file into the list of backups. Nothing changes until the user restores it. */
export function importData(store: Store, text: string): Promise<BackupInfo> {
  return write(store, "import", parseDump(text));
}
