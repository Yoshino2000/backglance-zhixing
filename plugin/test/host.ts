// A plugin database with the rules of Backglance's src-tauri/src/plugins/api/db.rs: every call opens
// the file, runs one statement and closes it.
import { constants, DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCommands } from "../backend/commands";
import { Store, type Call } from "../backend/store";

const MAX_LENGTH = 256_000;
const DENIED = new Set(["load_extension", "fts3_tokenizer", "json_group_array", "jsonb_group_array", "json_group_object", "jsonb_group_object"]);
const PRAGMAS = new Set(["user_version", "table_info", "table_xinfo", "index_list", "index_info", "foreign_key_list"]);
const c = constants as unknown as Record<string, number>;
const FORBIDDEN = new Set([
  c.SQLITE_ATTACH, c.SQLITE_DETACH, c.SQLITE_CREATE_TEMP_INDEX, c.SQLITE_CREATE_TEMP_TABLE, c.SQLITE_CREATE_TEMP_TRIGGER,
  c.SQLITE_CREATE_TEMP_VIEW, c.SQLITE_DROP_TEMP_INDEX, c.SQLITE_DROP_TEMP_TABLE, c.SQLITE_DROP_TEMP_TRIGGER, c.SQLITE_DROP_TEMP_VIEW,
]);

export class Host {
  readonly dir = mkdtempSync(join(tmpdir(), "zhixing-plugin-"));
  readonly file = join(this.dir, "data.sqlite");
  calls: { method: string; params: { sql: string; params?: unknown[] } }[] = [];
  /** Runs before a call. Throwing makes the call fail. */
  before: (method: string, sql: string) => void | Promise<void> = () => {};
  after: (method: string, sql: string) => void = () => {};

  call: Call = async (method, params) => {
    const { sql, params: values = [] } = params as { sql: string; params?: (string | number | null)[] };
    this.calls.push({ method, params: { sql, params: values } });
    await this.before(method, sql);
    for (const value of values) {
      if (value !== null && !["string", "number", "boolean"].includes(typeof value)) throw new Error("bad params");
      if (typeof value === "string" && Buffer.byteLength(value) > MAX_LENGTH) throw new Error("string or blob too big");
    }
    const result = this.run(method, sql, values);
    this.after(method, sql);
    return JSON.parse(JSON.stringify(result));
  };

  private run(method: string, sql: string, values: (string | number | null)[]) {
    const db = new DatabaseSync(this.file, { timeout: 5000 });
    try {
      (db as unknown as { setAuthorizer(f: (...a: (string | number | null)[]) => number): void }).setAuthorizer((action, a, b, schema) => {
        const denied = schema === "temp" || FORBIDDEN.has(action as number)
          || (action === c.SQLITE_FUNCTION && DENIED.has(String(b).toLowerCase()))
          || (action === c.SQLITE_PRAGMA && !PRAGMAS.has(String(a).toLowerCase()))
          || ((action === c.SQLITE_CREATE_VTABLE || action === c.SQLITE_DROP_VTABLE) && b !== "fts5" && b !== "rtree");
        return denied ? c.SQLITE_DENY : c.SQLITE_OK;
      });
      const statement = db.prepare(sql);
      if (method === "db.query") {
        const rows = statement.all(...values);
        if (Buffer.byteLength(JSON.stringify(rows)) > 10_000_000) throw new Error("db.query results are limited to 10 MB; use LIMIT to read the rows a part at a time");
        return rows;
      }
      if (statement.columns().length) throw new Error("Execute returned results - did you mean to call query?");
      const { changes, lastInsertRowid } = statement.run(...values);
      return { changes: Number(changes), lastInsertRowid: Number(lastInsertRowid) };
    } finally {
      db.close();
    }
  }

  /** Reads the file directly, past the plugin's own code. */
  peek<T>(sql: string): T[] {
    const db = new DatabaseSync(this.file, { readOnly: true });
    try { return db.prepare(sql).all() as T[]; } finally { db.close(); }
  }
  remove() { rmSync(this.dir, { recursive: true, force: true }); }

  /** A page, or the background script: its own memory on the same file. */
  open() {
    const store = new Store(this.call);
    const events: string[] = [], notices: { body: string; sound: boolean }[] = [];
    const commands = createCommands(store, {
      emit: name => events.push(name), language: "zh-CN",
      notify: async (body, sound) => { notices.push({ body, sound }); },
    });
    const run = <T = never>(name: string, args: object = {}) => commands[name](args as Record<string, unknown>) as Promise<T>;
    return { store, run, events, notices };
  }
}
export type Window = ReturnType<Host["open"]>;
