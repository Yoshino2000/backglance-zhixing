// Where time went: a bar in parts, and a line for each part.
import type { ReactNode } from "react";
import { tr } from "../../src/locale";
import type { Tally } from "../backend/activity";
import { total } from "./days";
import { useLibrary, type Library } from "./library";
import { duration, Swatch } from "./parts";

export type Part = { key: string; name: string; color: string; seconds: number; project?: string; timed?: number };

/** Projects first, then the categories of what belongs to none. */
export function partsOf(tally: Tally, library: Library): Part[] {
  const projects = Object.entries(tally.projects).map(([id, p]): Part => {
    const list = library.places.get(id);
    return {
      key: id, project: id, name: list?.name ?? tr("已删除的项目"), color: !list ? "var(--rest)" : list.isInbox ? "var(--primary)" : list.color,
      seconds: p.timed + p.linked, timed: p.timed,
    };
  }).filter(p => p.seconds >= 30).sort((a, b) => b.seconds - a.seconds);
  const other = new Map<string, Part>();
  for (const { category, seconds } of tally.loose) {
    const key = category?.id ?? "", known = other.get(key);
    if (known) known.seconds += seconds;
    else other.set(key, { key: "category:" + key, name: category?.name ?? tr("未分类"), color: category?.color || "var(--rest)", seconds });
  }
  return [...projects, ...[...other.values()].filter(p => p.seconds >= 30).sort((a, b) => b.seconds - a.seconds)];
}

export function Stack({ parts, whole, label }: {
  parts: readonly Part[];
  /** What the full width stands for. */
  whole?: number; label?: string;
}) {
  const all = Math.max(whole ?? parts.reduce((n, p) => n + p.seconds, 0), 1);
  return <span className="z-stack" role="img" aria-label={label ?? parts.map(p => p.name + " " + duration(p.seconds)).join(", ")}>
    {parts.map(p => <i key={p.key} className={p.project ? "" : "loose"} title={p.name + " · " + duration(p.seconds)}
      style={{ width: p.seconds / all * 100 + "%", background: p.color }} />)}
  </span>;
}

/** The total of a day or a week, and how much of it was at the computer, if that differs. */
export function Sum({ tally, parts }: { tally: Tally; parts: readonly Part[] }) {
  const all = total(tally), away = all - tally.computer >= 60 && tally.computer >= 60;
  return <>
    <div><strong>{duration(all)}</strong>{away && <small>{tr("其中电脑上 {time}").replace("{time}", duration(tally.computer))}</small>}</div>
    <Stack parts={parts} />
  </>;
}

/** A task in such a list. One that is gone, or in an archived project, can only be looked at. */
export function TaskLine({ id, children }: { id: string; children: ReactNode }) {
  const library = useLibrary();
  return library.all.some(t => t.id === id) ? <button type="button" onClick={() => library.select(id)}>{children}</button> : <div>{children}</div>;
}

export function ShareList({ parts, open, most = Infinity }: { parts: readonly Part[]; open?: (listId: string) => void; most?: number }) {
  const library = useLibrary(), rest = parts.slice(most);
  return <ul className="z-share">
    {parts.slice(0, most).map(p => {
      const list = p.project && library.places.get(p.project), linked = p.seconds - (p.timed ?? 0);
      const note = p.project && p.timed && linked >= 60
        ? tr("计时 {a}，关联应用 {b}").replace("{a}", duration(p.timed)).replace("{b}", duration(linked)) : undefined;
      const text = <><Swatch color={p.color} /><span className="clip">{p.name}</span><time>{duration(p.seconds)}</time></>;
      return <li key={p.key} title={note} className={p.project ? "" : "loose"}>
        {open && list && !list.isInbox ? <button type="button" onClick={() => open(p.project!)}>{text}</button> : <div>{text}</div>}
      </li>;
    })}
    {rest.length > 0 && <li><div><Swatch /><span>{tr("其他 {n} 项").replace("{n}", String(rest.length))}</span>
      <time>{duration(rest.reduce((n, p) => n + p.seconds, 0))}</time></div></li>}
  </ul>;
}
