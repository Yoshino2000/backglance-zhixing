// What the days held: time records, the activity record of the background script, and Backglance's
// own totals for days, or apps, that it did not see.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { iso, move } from "../../src/lib/dates";
import type { Days } from "../backend/commands";
import { bounds, tally, type CategorySeconds, type DayRecord, type Tally } from "../backend/activity";
import { linksOn, type Links } from "../backend/links";
import { join, seconds, without, type LogItem } from "../backend/timing";
import { hindsight } from "../shim/host";
import { useLibrary } from "./library";
import { useEvery } from "./parts";
import { useTiming } from "./timing";

let allowed: string[] | undefined;
/** What the user has allowed. It may change while the page is open in a window of its own. */
export const permissions = () => (hindsight.call("permissions.list") as Promise<string[]>).then(list => (allowed = list), () => allowed ?? []);
export function usePermissions(): string[] | undefined {
  const [list, set] = useState(allowed);
  useEffect(() => {
    let live = true;
    void permissions().then(now => { if (live) set(now); });
    return () => { live = false; };
  }, []);
  return list;
}

/** Does `act` for every item, a few at a time. */
async function each<T, R>(items: readonly T[], act: (item: T) => Promise<R>, most = 8): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(most, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await act(items[i]); } }));
  return out;
}
/** Totals of days that are over do not change. */
const settled = new Map<string, CategorySeconds[]>();
async function totalsOf(date: string, readable: Promise<boolean>): Promise<CategorySeconds[] | undefined> {
  const known = settled.get(date);
  if (known || date > iso() || !await readable) return known;
  try {
    const rows = await hindsight.call("stats.day_by_category", { date }) as CategorySeconds[];
    const totals = rows.map(({ id, name, color, icon, seconds }) => ({ id, name, color, icon, seconds }));
    if (date < iso()) settled.set(date, totals);
    return totals;
  } catch {
    // Not among the days the user allowed
    return undefined;
  }
}

/** `links`: which project each app, category or rule counted for on that day. */
export type Day = { date: string; record?: DayRecord; links: Record<string, string>; tally: Tally };
export type DaysState = {
  days: Day[]; logs: LogItem[]; links: Links; picked: Days["picked"];
  /** False until the first answer. */
  ready: boolean;
};
export const RUNNING = "running";

export function useDays(from: string, until: string): DaysState {
  const library = useLibrary(), { running, version } = useTiming();
  const [loaded, set] = useState<{ key: string; data: Days; totals: Map<string, CategorySeconds[] | undefined> }>();
  const request = useRef(0), key = from + "|" + until;
  async function load() {
    const id = ++request.current, dates: string[] = [], readable = permissions().then(list => list.includes("stats.read"));
    for (let date = from; date <= until; date = move(date, 1)) dates.push(date);
    try {
      const [data, totals] = await Promise.all([
        invoke<Days>("days", { from, until }), each(dates, async date => [date, await totalsOf(date, readable)] as const),
      ]);
      if (id === request.current) set({ key, data, totals: new Map(totals) });
    } catch (e) {
      if (id === request.current) library.failed(e, () => void load());
    }
  }
  useEffect(() => {
    void load();
    return () => { ++request.current; };
  }, [key, version]);
  const { today, minute } = library, yesterday = move(today, -1);
  // A long time does not change much in a minute
  useEvery(from < move(today, -62) ? 600 : 60, () => void load(), from <= today && today <= until);

  const read = (data: Days, logs: readonly LogItem[], from: string, until: string) => {
    const days: Day[] = [];
    for (let date = from; date <= until; date = move(date, 1)) {
      const record = data.records[date], links = linksOn(data.links, date);
      days.push({ date, record, links, tally: tally(date, record, logs, links, loaded?.key === key ? loaded.totals.get(date) : undefined) });
    }
    return days;
  };
  // The running timer rarely has time from before yesterday, and then only that changes what is over
  const old = running?.spans.some(([a]) => a < bounds(yesterday)[0]) ?? false;
  const past = useMemo(() => loaded?.key === key && !old ? read(loaded.data, loaded.data.logs, from, until < yesterday ? until : move(yesterday, -1)) : [], [loaded, key, yesterday, old]);
  return useMemo(() => {
    const data: Days = loaded?.key === key ? loaded.data : { records: {}, logs: [], links: {}, picked: {} };
    let logs = data.logs;
    if (running) {
      const now = seconds(), taken = join(logs.flatMap(log => log.spans));
      const spans = without(join(running.since === null ? running.spans : [...running.spans, [running.since, Math.max(running.since, now)]]), taken);
      const task = library.all.find(t => t.id === running.taskId), listId = task?.listId ?? running.listId;
      if (spans.length) logs = [...logs, {
        id: RUNNING, taskId: running.taskId, title: task?.title ?? running.title, listId,
        listName: library.places.get(listId)?.name ?? "", spans, by: "timer",
      }];
    }
    const days = [...past, ...read(data, logs, past.length ? move(past[past.length - 1].date, 1) : from, until)];
    return { days, logs, links: data.links, picked: data.picked, ready: loaded?.key === key };
  }, [loaded, key, past, running, minute, library.all, library.places]);
}

/** Several days as one. */
export function sum(days: readonly Day[]): Tally {
  const all: Tally = { computer: 0, projects: {}, tasks: {}, loose: [] };
  const loose = new Map<string, Tally["loose"][number]>();
  for (const { tally: t } of days) {
    all.computer += t.computer;
    for (const [id, p] of Object.entries(t.projects)) {
      const total = (all.projects[id] ??= { timed: 0, linked: 0, apps: {} });
      total.timed += p.timed;
      total.linked += p.linked;
      for (const [app, spent] of Object.entries(p.apps)) total.apps[app] = (total.apps[app] ?? 0) + spent;
    }
    for (const [id, spent] of Object.entries(t.tasks)) all.tasks[id] = (all.tasks[id] ?? 0) + spent;
    for (const item of t.loose) {
      const key = item.app + "|" + (item.category?.id ?? ""), known = loose.get(key);
      if (known) known.seconds += item.seconds;
      else loose.set(key, { ...item });
    }
  }
  all.loose = [...loose.values()].sort((a, b) => b.seconds - a.seconds);
  return all;
}
/** All that a tally lists. More than the time at the computer when a task was timed away from it. */
export const total = (t: Tally) =>
  Object.values(t.projects).reduce((n, p) => n + p.timed + p.linked, 0) + t.loose.reduce((n, l) => n + l.seconds, 0);
