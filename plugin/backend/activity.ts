// Which app was in front, and when. Backglance gives plugins totals per day only, so the background
// script keeps the times itself, from the event it sends when another window comes to the front.
// There is one row a day, in a table of its own that only the background script writes: these rows
// change every half minute, and neither the page's copy of the library nor the backups need them.
import { projectFor } from "./links";
import type { Span } from "./state";
import type { Store } from "./store";
import { join, seconds, total, type LogItem } from "./timing";
import { day as dayNumber, dayText, todayKey } from "./time";

export type Category = { id: string; name: string; color: string; icon: string };
/** `rule`: the link for websites or titles that the window comes under. Of these two, nothing else is kept. */
export type Seen = { app: string; category: Category | null; rule?: string | null };
/** A stretch with one app in front. The last three are indexes; -1: no category. */
export type Use = [from: number, until: number, app: number, category: number, rule?: number];
export type DayRecord = { apps: string[]; categories: Category[]; rules?: string[]; uses: Use[] };
export type CategorySeconds = Category & { seconds: number };

/** Longer than this between two looks: the computer slept. */
const GAP = 120;
/** One row may hold 256,000 bytes. */
const MOST = 6000;
const SLIP = 20;

const instant = (date: string) => new Date(date + "T00:00:00").getTime() / 1000;
/** First second of a day, and of the day after it. */
export const bounds = (date: string): Span => [instant(date), instant(dayText(dayNumber(date) + 1))];

function pack({ apps, categories, rules, uses }: DayRecord): string {
  if (uses.length > MOST) {
    const kept: Use[] = [];
    for (const use of uses) {
      const last = kept[kept.length - 1];
      if (last && use[1] - use[0] < SLIP && use[0] - last[1] <= 2) last[1] = use[1];
      else kept.push([...use]);
    }
    uses = kept;
  }
  const at = uses[0]?.[0] ?? 0;
  return JSON.stringify({ at, apps, categories, rules, uses: uses.map(([from, until, ...what]) => [from - at, until - at, ...what]) });
}
function unpack(text: string): DayRecord {
  const { at, uses, ...lists } = JSON.parse(text) as DayRecord & { at: number };
  return { ...lists, uses: uses.map(([from, until, ...what]) => [from + at, until + at, ...what]) };
}

const AT_ONCE = 14;
export async function readDays(store: Store, from: string, until: string): Promise<Record<string, DayRecord>> {
  const days: Record<string, DayRecord> = {};
  // One result may hold 10 MB
  for (let first = dayNumber(from); first <= dayNumber(until); first += AT_ONCE) {
    const last = Math.min(dayNumber(until), first + AT_ONCE - 1);
    const rows = await store.query<{ date: string; data: string }>(
      "SELECT date, data FROM activity WHERE date BETWEEN ? AND ?", [dayText(first), dayText(last)]);
    for (const row of rows) days[row.date] = unpack(row.data);
  }
  return days;
}

/** Run by the background script. Times come in milliseconds, as in the rest of its code. */
export class Recorder {
  private readonly days = new Map<string, DayRecord>();
  private readonly dirty = new Set<string>();
  private open: { seen: Seen; from: number } | null = null;
  private readonly store: Store;
  constructor(store: Store) { this.store = store; }

  async start(now = Date.now()) {
    const today = todayKey(now), known = (await readDays(this.store, today, today))[today];
    if (known && !this.days.has(today)) this.days.set(today, known);
  }

  /** Something else is in front since `at`. null: the user left, or the window is not to be recorded. */
  see(seen: Seen | null, at: number) {
    const s = seconds(at);
    if (this.open && s > this.open.from) this.add(this.open.seen, this.open.from, s);
    // Backglance notices minutes later that the user left, and says since when
    else if (this.open) this.cut(s);
    this.open = seen && { seen, from: s };
  }
  look(now = Date.now()) {
    if (!this.open) return;
    const s = seconds(now);
    if (s > this.open.from && s - this.open.from <= GAP) this.add(this.open.seen, this.open.from, s);
    this.open.from = s;
  }
  async flush(now = Date.now()) {
    for (const date of [...this.dirty]) {
      this.dirty.delete(date);
      try {
        await this.store.execute(
          "INSERT INTO activity(date, data) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET data = excluded.data",
          [date, pack(this.days.get(date)!)]);
      } catch (error) {
        this.dirty.add(date);
        throw error;
      }
    }
    // Yesterday may still be cut back shortly after midnight
    const oldest = dayText(dayNumber(todayKey(now)) - 1);
    for (const date of this.days.keys()) if (date < oldest) this.days.delete(date);
  }
  forget() {
    this.days.clear();
    this.dirty.clear();
  }

  private add(seen: Seen, from: number, until: number) {
    while (from < until) {
      const date = todayKey(from * 1000), end = Math.min(until, bounds(date)[1]);
      let record = this.days.get(date);
      if (!record) this.days.set(date, record = { apps: [], categories: [], uses: [] });
      const { apps, categories, uses } = record;
      const rules = seen.rule ? (record.rules ??= []) : [];
      let app = apps.indexOf(seen.app);
      if (app < 0) app = apps.push(seen.app) - 1;
      let category = seen.category ? categories.findIndex(c => c.id === seen.category!.id) : -1;
      if (seen.category && category < 0) category = categories.push(seen.category) - 1;
      // The user may have given it another name or colour
      else if (seen.category) categories[category] = seen.category;
      let rule = seen.rule ? rules.indexOf(seen.rule) : undefined;
      if (rule === -1) rule = rules.push(seen.rule!) - 1;
      const last = uses[uses.length - 1];
      if (last && last[2] === app && last[3] === category && last[4] === rule && from - last[1] <= 2) last[1] = end;
      else uses.push(rule === undefined ? [from, end, app, category] : [from, end, app, category, rule]);
      this.dirty.add(date);
      from = end;
    }
  }
  private cut(at: number) {
    for (const [date, { uses }] of this.days) {
      while (uses.length && uses[uses.length - 1][1] > at) {
        const last = uses[uses.length - 1];
        if (last[0] >= at) uses.pop();
        else last[1] = at;
        this.dirty.add(date);
      }
    }
  }
}

// ---------------------------------------------------------------- what the time went to

export type Loose = { app: string; category: Category | null; seconds: number };
export type Tally = {
  /** Time at the computer. */
  computer: number;
  /** By project: time recorded on its tasks, and other time linked to it, which is also given by app. */
  projects: Record<string, { timed: number; linked: number; apps: Record<string, number> }>;
  tasks: Record<string, number>;
  /** Time at the computer that belongs to no project, longest first. */
  loose: Loose[];
};

/** Every second counts once: for the task that was running, else for the project that the window, its
 * app or its category is linked to. `links` are those of this day. `stats` are Backglance's own totals
 * of the day. They fill in what this plugin did not see, such as the days before it was installed. */
export function tally(date: string, record: DayRecord | undefined, logs: readonly LogItem[],
  links: Readonly<Record<string, string>>, stats: readonly CategorySeconds[] | undefined): Tally {
  const [start, end] = bounds(date);
  const clip = (spans: readonly Span[]) => spans.map(([a, b]): Span => [Math.max(a, start), Math.min(b, end)]).filter(([a, b]) => a < b);
  const projects: Tally["projects"] = {}, tasks: Tally["tasks"] = {};
  const project = (id: string) => (projects[id] ??= { timed: 0, linked: 0, apps: {} });
  for (const log of logs) {
    const spent = total(clip(log.spans));
    if (!spent) continue;
    project(log.listId).timed += spent;
    tasks[log.taskId] = (tasks[log.taskId] ?? 0) + spent;
  }
  const timed = join(logs.flatMap(log => clip(log.spans)));

  let computer = 0, next = 0;
  const seen = new Map<string, number>(), rest = new Map<string, Loose & { rule?: string }>();
  for (const [from, until, app, index, rule] of record?.uses ?? []) {
    const category = record!.categories[index] ?? null;
    computer += until - from;
    if (category) seen.set(category.id, (seen.get(category.id) ?? 0) + until - from);
    while (next < timed.length && timed[next][1] <= from) next++;
    let left = until - from;
    for (let i = next; i < timed.length && timed[i][0] < until; i++)
      left -= Math.min(until, timed[i][1]) - Math.max(from, timed[i][0]);
    if (left <= 0) continue;
    const key = app + "|" + index + "|" + (rule ?? ""), known = rest.get(key);
    if (known) known.seconds += left;
    else rest.set(key, { app: record!.apps[app], category, seconds: left, rule: rule === undefined ? undefined : record!.rules?.[rule] });
  }
  for (const { seconds: spent, ...category } of stats ?? []) {
    const missing = spent - (seen.get(category.id) ?? 0);
    if (missing < 60) continue;
    computer += missing;
    rest.set("|" + category.id, { app: "", category, seconds: missing });
  }
  const loose = new Map<string, Loose>();
  for (const { rule, ...item } of rest.values()) {
    const listId = projectFor(links, item.app, item.category, rule), key = item.app + "|" + (item.category?.id ?? "");
    if (listId) {
      const p = project(listId), name = item.app || item.category!.name;
      p.linked += item.seconds;
      p.apps[name] = (p.apps[name] ?? 0) + item.seconds;
    } else if (loose.has(key)) loose.get(key)!.seconds += item.seconds;
    else loose.set(key, item);
  }
  return { computer, projects, tasks, loose: [...loose.values()].sort((a, b) => b.seconds - a.seconds) };
}

export type Block = {
  from: number; until: number; category: Category | null;
  /** The project most of it counts for, and the rule for websites or titles that says so. */
  project?: string; rule?: string;
  /** Time in front between `from` and `until`, and the apps it went to, longest first. */
  seconds: number; apps: { name: string; seconds: number }[];
};

/** A day changes hands thousands of times. For the eye: slots of a few minutes, each with the
 * category and project that had most of it, joined where neighbours agree. */
export function blocks({ apps, categories, rules, uses }: DayRecord, links: Readonly<Record<string, string>> = {}, slot = 300): Block[] {
  type Slot = { from: number; until: number; byKind: Map<string, number>; byApp: Map<number, number>; byRule: Map<string, number>; seconds: number };
  const slots = new Map<number, Slot>();
  const add = <K,>(counts: Map<K, number>, key: K, seconds: number) => void counts.set(key, (counts.get(key) ?? 0) + seconds);
  for (const [from, until, app, category, index] of uses) {
    const rule = index === undefined ? undefined : rules?.[index], project = projectFor(links, apps[app], categories[category], rule);
    for (let at = from; at < until;) {
      const n = Math.floor(at / slot), end = Math.min(until, (n + 1) * slot);
      let s = slots.get(n);
      if (!s) slots.set(n, s = { from: at, until: end, byKind: new Map(), byApp: new Map(), byRule: new Map(), seconds: 0 });
      s.until = end;
      s.seconds += end - at;
      add(s.byKind, category + "|" + (project ?? ""), end - at);
      add(s.byApp, app, end - at);
      if (project) add(s.byRule, project + "|" + (rule && links[rule] ? rule : ""), end - at);
      at = end;
    }
  }
  const top = <K,>(counts: Map<K, number>) => [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  type Run = { first: number; last: number; kind: string; slots: Slot[] };
  let runs: Run[] = [];
  for (const [n, s] of [...slots].sort((a, b) => a[0] - b[0])) {
    // A glance at the screen is not worth a block
    if (s.seconds < slot / 5) continue;
    const kind = top(s.byKind), last = runs[runs.length - 1];
    if (last && last.last === n - 1 && last.kind === kind) { last.last = n; last.slots.push(s); }
    else runs.push({ first: n, last: n, kind, slots: [s] });
  }
  // One slot of something else in the middle belongs to what surrounds it
  const joined: Run[] = [];
  for (let i = 0; i < runs.length; i++) {
    const last = joined[joined.length - 1], run = runs[i], after = runs[i + 1];
    const between = last && after && run.slots.length === 1 && last.last === run.first - 1 && after.first === run.last + 1
      && last.kind === after.kind;
    if (between) {
      last.slots.push(...run.slots, ...after.slots);
      last.last = after.last;
      i++;
    } else if (last && last.kind === run.kind && last.last === run.first - 1) {
      last.slots.push(...run.slots);
      last.last = run.last;
    } else joined.push({ ...run, slots: [...run.slots] });
  }
  runs = joined;
  return runs.map(run => {
    const byApp = new Map<number, number>(), byRule = new Map<string, number>();
    const cut = run.kind.indexOf("|"), project = run.kind.slice(cut + 1) || undefined;
    for (const s of run.slots) {
      for (const [app, spent] of s.byApp) add(byApp, app, spent);
      for (const [key, spent] of s.byRule) if (key.startsWith(project + "|")) add(byRule, key.slice(key.indexOf("|") + 1), spent);
    }
    return {
      from: run.slots[0].from, until: run.slots[run.slots.length - 1].until, category: categories[Number(run.kind.slice(0, cut))] ?? null,
      project, rule: (byRule.size && top(byRule)) || undefined,
      seconds: run.slots.reduce((n, s) => n + s.seconds, 0),
      apps: [...byApp].sort((a, b) => b[1] - a[1]).map(([app, spent]) => ({ name: apps[app], seconds: spent })),
    };
  });
}

/** Backglance itself. Someone who looks at it is not doing anything else. */
export const OWN = /^(hindsight|backglance)(\.exe)?$/i;
/** Work that ended longer ago than this is not what the user is about to go on with. */
const RECENT = 600;
/** Since when the user has been doing what they were doing until a moment ago. */
export function workSince(record: DayRecord | undefined, links: Readonly<Record<string, string>>, now = seconds()): number | null {
  if (!record) return null;
  const uses = record.uses.filter(([, , app]) => !OWN.test(record.apps[app])), all = blocks({ ...record, uses }, links), last = all[all.length - 1];
  return last && now - last.until <= RECENT ? last.from : null;
}

/** The apps in front during `spans`, longest first. */
export function appsDuring(record: DayRecord | undefined, spans: readonly Span[]): { name: string; seconds: number }[] {
  const times = new Map<number, number>();
  for (const [from, until, app] of record?.uses ?? [])
    for (const [a, b] of spans) {
      const spent = Math.min(until, b) - Math.max(from, a);
      if (spent > 0) times.set(app, (times.get(app) ?? 0) + spent);
    }
  return [...times].sort((a, b) => b[1] - a[1]).map(([app, spent]) => ({ name: record!.apps[app], seconds: spent }));
}
