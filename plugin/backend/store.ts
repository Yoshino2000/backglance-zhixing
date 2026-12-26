// The plugin's own SQLite, reached through hindsight.call(). Every call opens the database, runs
// exactly one statement and closes it, so a transaction cannot span two calls. All rows a command
// changes are therefore sent as one JSON payload, and a trigger applies them inside one INSERT.
//
// The page, its second window and the background script each keep a copy of the rows in memory.
// Every commit has the next revision number: a commit made against an old copy is refused, the copy
// catches up, and the command runs again.
import { AppError, errorText } from "./error";
import { emptyTables, kinds, Tx, upgrade, type Change, type Kind, type Tables } from "./state";

export type Call = (method: string, params?: unknown) => Promise<unknown>;
type Raw = { kind: string; id: string; data: string | null; rev: number };

/** Hindsight allows 256,000 bytes in one value and in one row. */
const PART_BYTES = 200_000;
const PAGE_ROWS = 400;
const STALE = "zhixing: stale revision";
const HOUR = 3_600_000;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS records(
    kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT, rev INTEGER NOT NULL, PRIMARY KEY(kind, id)) WITHOUT ROWID`,
  "CREATE INDEX IF NOT EXISTS records_rev ON records(rev)",
  "CREATE TABLE IF NOT EXISTS commits(rev INTEGER PRIMARY KEY, token TEXT NOT NULL, data TEXT)",
  `CREATE TABLE IF NOT EXISTS staging(
    token TEXT NOT NULL, part INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(token, part))`,
  // Deleted rows stay as tombstones so that other copies see the deletion. Below this revision they
  // are gone, and a copy that old has to be read again in full.
  "CREATE TABLE IF NOT EXISTS floor(id INTEGER PRIMARY KEY CHECK(id = 1), rev INTEGER NOT NULL)",
  "INSERT OR IGNORE INTO floor(id, rev) VALUES (1, 0)",
  `CREATE TABLE IF NOT EXISTS backups(
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL, tasks INTEGER NOT NULL, trash INTEGER NOT NULL,
    lists INTEGER NOT NULL, hash TEXT NOT NULL, bytes INTEGER NOT NULL, parts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS backup_parts(
    id TEXT NOT NULL, part INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id, part))`,
  "CREATE TABLE IF NOT EXISTS activity(date TEXT PRIMARY KEY, data TEXT NOT NULL)",
  `CREATE TRIGGER IF NOT EXISTS commit_order BEFORE INSERT ON commits
    WHEN NEW.rev <> (SELECT coalesce(max(rev), 0) + 1 FROM commits)
    BEGIN SELECT RAISE(ABORT, '${STALE}'); END`,
  `CREATE TRIGGER IF NOT EXISTS commit_apply AFTER INSERT ON commits BEGIN
    INSERT INTO records(kind, id, data, rev)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), NEW.rev
      FROM json_each(NEW.data) WHERE true
      ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, rev = excluded.rev;
    INSERT INTO records(kind, id, data, rev)
      SELECT json_extract(e.value, '$[0]'), json_extract(e.value, '$[1]'), json_extract(e.value, '$[2]'), NEW.rev
      FROM staging s, json_each(s.data) e WHERE s.token = NEW.token
      ON CONFLICT(kind, id) DO UPDATE SET data = excluded.data, rev = excluded.rev;
    DELETE FROM staging WHERE token = NEW.token;
    DELETE FROM commits WHERE rev < NEW.rev - 50;
    UPDATE commits SET data = NULL WHERE rev = NEW.rev;
  END`,
  `CREATE TRIGGER IF NOT EXISTS floor_raise AFTER UPDATE ON floor BEGIN
    DELETE FROM records WHERE data IS NULL AND rev <= NEW.rev;
  END`,
];

const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).length;

/** Splits rows into JSON arrays that each fit in one value. */
export function pack(changes: Change[], limit = PART_BYTES): string[] {
  const parts: string[] = [];
  let items: string[] = [], size = 2;
  for (const { kind, id, row } of changes) {
    const item = JSON.stringify([kind, id, row && JSON.stringify(row)]);
    const bytes = byteLength(item) + 1;
    if (bytes + 2 > limit) throw new AppError("内容过长，请缩短后再保存。");
    if (size + bytes > limit) {
      parts.push("[" + items.join(",") + "]");
      items = [];
      size = 2;
    }
    items.push(item);
    size += bytes;
  }
  if (items.length) parts.push("[" + items.join(",") + "]");
  return parts;
}

function databaseError(error: unknown): AppError {
  const text = errorText(error);
  if (text.includes("storage_mb")) return new AppError("请在 Backglance 的插件设置里允许知行使用磁盘空间。");
  if (text.includes("disk is full")) return new AppError("知行的存储空间已满，请先删除旧备份。");
  return new AppError("数据库错误：" + text);
}

export class Store {
  tables: Tables = emptyTables();
  rev = 0;
  /** Rows changed by another copy, after they are applied here. */
  onRemote: (changes: Change[]) => void = () => {};
  /** Called after every commit made here. */
  onCommit: () => void = () => {};
  private readonly call: Call;
  private opened?: Promise<void>;
  private pulling?: Promise<void>;
  private nextPull?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();

  constructor(call: Call) { this.call = call; }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    try {
      return await this.call("db.query", { sql, params }) as T[];
    } catch (error) {
      throw databaseError(error);
    }
  }
  async execute(sql: string, params: unknown[] = []): Promise<number> {
    try {
      return (await this.call("db.execute", { sql, params }) as { changes: number }).changes;
    } catch (error) {
      throw databaseError(error);
    }
  }

  open(): Promise<void> {
    this.opened ??= this.load().catch(error => {
      // The user may allow the storage later: the next call tries again
      this.opened = undefined;
      throw error;
    });
    return this.opened;
  }

  private async load() {
    for (const sql of SCHEMA) await this.execute(sql);
    await this.reload();
  }

  private async reload() {
    const [head] = await this.query<{ rev: number }>("SELECT coalesce(max(rev), 0) AS rev FROM commits");
    const tables = emptyTables();
    let kind = "", id = "", size = PAGE_ROWS;
    for (;;) {
      let rows: Raw[];
      try {
        rows = await this.query<Raw>(`SELECT kind, id, data, rev FROM records
          WHERE (kind, id) > (?, ?) AND data IS NOT NULL ORDER BY kind, id LIMIT ?`, [kind, id, size]);
      } catch (error) {
        // One result may hold 10 MB: read large rows a few at a time
        if (size > 25 && errorText(error).includes("10 MB")) { size = Math.floor(size / 4); continue; }
        throw error;
      }
      for (const row of rows) apply(tables, row);
      if (rows.length < size) break;
      ({ kind, id } = rows[rows.length - 1]);
    }
    this.tables = tables;
    this.rev = head.rev;
    // Commits made while the pages above were read
    await this.catchUp();
  }

  private async catchUp(): Promise<Change[]> {
    const rows = await this.query<Raw>(`SELECT '#floor' AS kind, '' AS id, NULL AS data, rev FROM floor
      UNION ALL SELECT kind, id, data, rev FROM records WHERE rev > ?`, [this.rev]);
    const floor = rows.find(row => row.kind === "#floor");
    if (floor && floor.rev > this.rev) {
      const before = this.tables;
      await this.reload();
      return difference(before, this.tables);
    }
    const changes: Change[] = [];
    for (const row of rows) {
      if (row.kind === "#floor") continue;
      changes.push(apply(this.tables, row));
      if (row.rev > this.rev) this.rev = row.rev;
    }
    return changes;
  }

  /** Brings this copy up to date. Calls made while one is running share the one after it. */
  pull(): Promise<void> {
    if (!this.pulling) {
      this.pulling = this.pullOnce().finally(() => { this.pulling = undefined; });
      return this.pulling;
    }
    this.nextPull ??= this.pulling.catch(() => {}).then(() => {
      this.nextPull = undefined;
      return this.pull();
    });
    return this.nextPull;
  }

  private async pullOnce() {
    await this.open();
    const changes = await this.catchUp();
    if (changes.length) this.onRemote(changes);
  }

  async read<T>(command: (tx: Tx) => T): Promise<T> {
    await this.pull();
    return command(new Tx(this.tables));
  }

  /** Runs `command` on the newest rows and writes what it changed. It may run more than once. */
  write<T>(command: (tx: Tx) => T): Promise<T> {
    const result = this.writes.then(() => this.commit(command));
    this.writes = result.catch(() => {});
    return result;
  }

  private async commit<T>(command: (tx: Tx) => T): Promise<T> {
    for (let attempt = 0; attempt < 12; attempt++) {
      await this.pull();
      const rev = this.rev;
      const tx = new Tx(this.tables);
      const result = command(tx);
      const changes = tx.changes();
      if (!changes.length) return result;
      if (await this.send(changes, rev + 1)) {
        this.onCommit();
        return result;
      }
    }
    throw new AppError("资料库正忙，请稍后重试。");
  }

  private async send(changes: Change[], rev: number): Promise<boolean> {
    const token = crypto.randomUUID();
    const parts = pack(changes);
    if (parts.length > 1) {
      for (const [part, data] of parts.entries())
        await this.execute("INSERT INTO staging(token, part, at, data) VALUES (?, ?, ?, ?)", [token, part, Date.now(), data]);
    }
    try {
      await this.execute("INSERT INTO commits(rev, token, data) VALUES (?, ?, ?)",
        [rev, token, parts.length > 1 ? null : parts[0]]);
    } catch (error) {
      if (errorText(error).includes(STALE)) return false;
      // The reply can get lost after the commit went through: look before reporting a failure
      const [last] = await this.query<{ token: string }>("SELECT token FROM commits WHERE rev = ?", [rev]);
      if (last?.token !== token) throw error;
    }
    // A pull may already have fetched this commit, or later ones
    if (this.rev === rev - 1) {
      for (const { kind, id, row } of changes) {
        if (row) (this.tables[kind] as Map<string, unknown>).set(id, row);
        else this.tables[kind].delete(id);
      }
      this.rev = rev;
    }
    return true;
  }

  /** Removes leftovers of interrupted writes and old tombstones. Run by the background script. */
  async clean(now = Date.now()) {
    await this.open();
    await this.execute("DELETE FROM staging WHERE at < ?", [now - HOUR]);
    await this.execute("DELETE FROM backup_parts WHERE at < ? AND id NOT IN (SELECT id FROM backups)", [now - HOUR]);
    await this.execute("UPDATE floor SET rev = max(rev, ?) WHERE id = 1", [this.rev - 2000]);
  }
}

function apply(tables: Tables, { kind, id, data }: Raw): Change {
  const known = kinds.includes(kind as Kind);
  const change = { kind: kind as Kind, id, row: data === null ? null : upgrade(kind, JSON.parse(data)) } as Change;
  // A newer version of the plugin may have written kinds this one does not know
  if (!known) return change;
  if (change.row) (tables[change.kind] as Map<string, unknown>).set(id, change.row);
  else tables[change.kind].delete(id);
  return change;
}

function difference(before: Tables, after: Tables): Change[] {
  const changes: Change[] = [];
  for (const kind of kinds) {
    for (const [id, row] of after[kind])
      if (JSON.stringify(before[kind].get(id)) !== JSON.stringify(row)) changes.push({ kind, id, row });
    for (const id of before[kind].keys()) if (!after[kind].has(id)) changes.push({ kind, id, row: null });
  }
  return changes;
}
