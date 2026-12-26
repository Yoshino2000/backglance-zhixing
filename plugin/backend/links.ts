// Which project the time in something belongs to, and on which days. Something is an app, a category
// of Backglance, a website, or any window with certain words in its title. Every one of them keeps
// its history: a change counts from a day on, and the days before it stay as they were.
import { fail } from "./error";
import type { LinkRow, Period, Tx } from "./state";
import { day, dayText, todayKey } from "./time";

export type Links = Record<string, Period[]>;
type Days = Pick<Period, "from" | "until">;

const SOURCE = /^(app|category|site|title):.{1,300}$/s;
const before = (date: string) => dayText(day(date) - 1);
const after = (date: string) => dayText(day(date) + 1);

/** `periods` once the days of `next` have gone to its project, or to none. */
export function lay(periods: readonly Period[], { listId, from, until }: Days & { listId: string | null }): Period[] {
  const out: Period[] = listId === null ? [] : [{ listId, from, until }];
  for (const p of periods) {
    // What sticks out at either end
    if (from && (!p.from || p.from < from)) out.push({ ...p, until: p.until && p.until < from ? p.until : before(from) });
    if (until && (!p.until || p.until > until)) out.push({ ...p, from: p.from && p.from > until ? p.from : after(until) });
  }
  const joined: Period[] = [];
  for (const p of out.sort((a, b) => ((a.from ?? "") < (b.from ?? "") ? -1 : 1))) {
    const last = joined[joined.length - 1];
    if (last?.listId === p.listId && last.until && p.from && after(last.until) === p.from) last.until = p.until;
    else joined.push({ ...p });
  }
  return joined;
}

export const isRule = (source: string) => /^(site|title):/.test(source);
export const nameOf = (source: string) => source.slice(source.indexOf(":") + 1);
/** The id for what the user typed. A website comes as Backglance names it: without www. and what follows the domain. */
export function sourceFor(kind: "app" | "category" | "site" | "title", text: string): string {
  text = text.trim();
  if (kind === "site") text = text.toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/[/?#:].*$/s, "").replace(/^www\./, "").replace(/\.+$/, "");
  return kind + ":" + text;
}
/** Titles are compared without case, so two ids that differ only in case are the same rule. */
function known(tx: Tx, source: string): LinkRow | undefined {
  const same = source.toLocaleLowerCase();
  return tx.get("link", source) ?? (source.startsWith("title:") ? tx.all("link").find(link => link.id.toLocaleLowerCase() === same) : undefined);
}

function checkDays({ from, until }: Days) {
  for (const date of [from, until]) if (date) day(date);
  if ((from && from > todayKey()) || (from && until && until < from)) fail("请检查起止日期。");
}
function store(tx: Tx, id: string, periods: Period[]) {
  if (periods.length) tx.put("link", { id, periods });
  else tx.del("link", id);
}

/** Gives the days to a project, or to none. `instead`: the period this one replaces. Returns what was there, for undo. */
export function setLink(tx: Tx, source: string, listId: string | null, days: Partial<Days> = {}, instead?: Days): LinkRow {
  if (!SOURCE.test(source)) fail("请检查应用或分类。");
  const next = { listId, from: days.from || null, until: days.until || null };
  checkDays(next);
  if (listId !== null) {
    const list = tx.get("list", listId);
    if (!list || list.deletedAt || list.archivedAt || list.isInbox) fail("项目已被移除，请重新选择。");
  }
  const row = known(tx, source), old: LinkRow = { id: row?.id ?? source, periods: row?.periods ?? [] };
  const same = (p: Period) => p.listId === listId && p.from === instead!.from && p.until === instead!.until;
  if (instead && !old.periods.some(same)) fail("归属已变化，请刷新后重试。");
  store(tx, old.id, lay(instead ? old.periods.filter(p => !same(p)) : old.periods, next));
  return old;
}
export function restoreLink(tx: Tx, { id, periods }: LinkRow) {
  if (!SOURCE.test(id)) fail("请检查应用或分类。");
  for (const p of periods) checkDays(p);
  store(tx, id, periods.filter(p => tx.get("list", p.listId)));
}

const archivedOn = (tx: Tx, listId: string) => {
  const at = tx.get("list", listId)?.archivedAt;
  return at ? todayKey(Date.parse(at)) : null;
};
/** All links that count. Those of a deleted project rest until it is restored, and a project takes no more
 * time after the day it was archived. */
export function linksOf(tx: Tx): Links {
  const links: Links = {};
  for (const { id, periods } of tx.all("link")) {
    const live = periods.flatMap((p): Period[] => {
      const list = tx.get("list", p.listId), end = archivedOn(tx, p.listId);
      if (!list || list.deletedAt) return [];
      if (!end || (p.until && p.until <= end)) return [p];
      return p.from && p.from > end ? [] : [{ ...p, until: end }];
    });
    if (live.length) links[id] = live;
  }
  return links;
}
/** A project comes back from the archive: it goes on from today, without the time in between. */
export function resumeLinks(tx: Tx, listId: string, today = todayKey()) {
  const end = archivedOn(tx, listId);
  if (!end || end >= today) return;
  for (const { id, periods } of tx.all("link")) {
    if (!periods.some(p => p.listId === listId && (!p.until || p.until > end))) continue;
    // Only a period without an end was still running, and nothing else has taken its place since
    const next = periods.flatMap((p): Period[] => p.listId !== listId || (p.until && p.until <= end) ? [p]
      : [...(p.from && p.from > end ? [] : [{ ...p, until: end }]), ...(p.until ? [] : [{ listId, from: today, until: null }])]);
    store(tx, id, next);
  }
}
/** Removes projects that are gone for good. */
export function dropLinks(tx: Tx, lists: ReadonlySet<string>) {
  for (const { id, periods } of tx.all("link"))
    if (periods.some(p => lists.has(p.listId))) store(tx, id, periods.filter(p => !lists.has(p.listId)));
}

/** What belongs to which project on one day. */
export function linksOn(links: Links, date: string): Record<string, string> {
  const day: Record<string, string> = {};
  for (const [source, periods] of Object.entries(links)) {
    const p = periods.find(p => (!p.from || p.from <= date) && (!p.until || date <= p.until));
    if (p) day[source] = p.listId;
  }
  return day;
}
/** The rule a window comes under: the longest words found in its title, else the closest website. */
export function ruleFor(links: Readonly<Record<string, string>>, title?: string | null, host?: string | null): string | null {
  const words = (title ?? "").toLocaleLowerCase();
  let best: string | null = null, site: string | null = null;
  for (const source of Object.keys(links)) {
    const name = nameOf(source);
    if (source.startsWith("title:") && words.includes(name.toLocaleLowerCase()) && (!best || source.length > best.length)) best = source;
    if (source.startsWith("site:") && host && (host === name || host.endsWith("." + name)) && (!site || source.length > site.length)) site = source;
  }
  return best ?? site;
}
/** Where the time in a window goes: by its rule, else by its app, else by its category. */
export const projectFor = (links: Readonly<Record<string, string>>, app: string, category?: { id: string } | null, rule?: string | null): string | undefined =>
  (rule ? links[rule] : undefined) ?? (app ? links["app:" + app] : undefined) ?? (category ? links["category:" + category.id] : undefined);
