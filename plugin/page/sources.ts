// The apps and categories that the user can choose from: for a project, or for a reminder.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { iso, move } from "../../src/lib/dates";
import { tr } from "../../src/locale";
import { OWN } from "../backend/activity";
import type { Days } from "../backend/commands";
import { hindsight } from "../shim/host";

/** `key`: as in a link, app:Code or category:id. */
export type Source = { key: string; name: string; note: string; color?: string };

/** Categories, then apps, those used most in the last two weeks first. undefined: neither may be read. */
async function find(): Promise<Source[] | undefined> {
  const [categories, apps, days] = await Promise.all([
    hindsight.call("categories.list").catch(() => null) as Promise<{ id: string; name: string; color: string }[] | null>,
    hindsight.call("categories.app.list").catch(() => null) as Promise<{ app: string; categoryId: string | null }[] | null>,
    invoke<Days>("days", { from: move(iso(), -13), until: iso() }).catch(() => null),
  ]);
  const used = new Map<string, number>(), kinds = new Map((categories ?? []).map(c => [c.id, { name: c.name, color: c.color }])), names = new Map((apps ?? []).map(a => [a.app, a.categoryId]));
  for (const record of Object.values(days?.records ?? {})) for (const [from, until, app, index] of record.uses) {
    const name = record.apps[app], category = record.categories[index];
    // Not every app has a category in Backglance
    if (!names.has(name)) names.set(name, category?.id ?? null);
    if (category && !kinds.has(category.id)) kinds.set(category.id, category);
    for (const key of ["app:" + name, "category:" + category?.id]) used.set(key, (used.get(key) ?? 0) + until - from);
  }
  if (!categories && !apps && !names.size) return undefined;
  const byUse = (a: Source, b: Source) => (used.get(b.key) ?? 0) - (used.get(a.key) ?? 0) || a.name.localeCompare(b.name);
  return [
    ...[...kinds].map(([id, { name, color }]): Source => ({ key: "category:" + id, name, note: tr("分类"), color: color || undefined })).sort(byUse),
    ...[...names].filter(([name]) => name && !OWN.test(name)).map(([name, id]): Source => ({ key: "app:" + name, name, note: kinds.get(id ?? "")?.name ?? "" })).sort(byUse),
  ];
}
export function useSources(): Source[] | undefined {
  const [found, set] = useState<Source[] | undefined>([]);
  useEffect(() => {
    let live = true;
    void find().then(list => { if (live) set(list); });
    return () => { live = false; };
  }, []);
  return found;
}

let names: Promise<Map<string, string>> | undefined;
/** When the user wants to be reminded, in words: 用到「WeChat」时. */
export function useCueText(cue: string | null | undefined): string {
  const category = cue?.startsWith("category:") ? cue.slice(9) : "", [name, set] = useState("");
  useEffect(() => {
    if (!category) return;
    let live = true;
    names ??= (hindsight.call("categories.list") as Promise<{ id: string; name: string }[]>).then(list => new Map(list.map(c => [c.id, c.name])), () => { names = undefined; return new Map(); });
    void names.then(all => { if (live) set(all.get(category) ?? ""); });
    return () => { live = false; };
  }, [category]);
  if (!cue) return "";
  return cue === "back" ? tr("回到电脑时") : tr("用到「{name}」时").replace("{name}", () => (category ? name || tr("分类") : cue.slice(4)));
}
