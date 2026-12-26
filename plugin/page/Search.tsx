// Finds a task or a project from any page.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import * as api from "../../src/api";
import { md } from "../../src/lib/dates";
import { tr } from "../../src/locale";
import { Dot, I } from "../../src/ui";
import type { Go } from "./App";
import { useLibrary } from "./library";

type Hit = { key: string; title: string; note: string; color: string; done?: boolean; act: () => void };

export function Search({ go, close }: { go: Go; close: () => void }) {
  const library = useLibrary(), dialog = useRef<HTMLDialogElement>(null), list = useRef<HTMLDivElement>(null);
  const [text, type] = useState(""), [found, find] = useState<ReadonlySet<string> | null>(null), [chosen, choose] = useState(0);
  const words = text.trim();
  useEffect(() => { const el = dialog.current!; el.showModal(); return () => el.close(); }, []);
  useEffect(() => {
    if (!words) { find(null); return; }
    let live = true;
    const timer = setTimeout(() => void api.searchTaskIds(words).then(ids => { if (live) { find(new Set(ids)); choose(0); } }, library.failed), 80);
    return () => { live = false; clearTimeout(timer); };
  }, [words, library.data]);

  const hits = useMemo((): Hit[] => {
    if (!words) return library.open.filter(t => t.inToday).slice(0, 8).map(t => task(t));
    const same = words.toLocaleLowerCase();
    const projects = [...library.projects, ...library.archived].filter(p => p.name.toLocaleLowerCase().includes(same)).map((p): Hit => ({
      key: p.id, title: p.name, note: tr(p.archived ? "已归档的项目" : "项目"), color: p.color, act: () => go({ page: "projects", id: p.id }),
    }));
    return [...projects, ...library.all.filter(t => found?.has(t.id)).slice(0, 60).map(task)];
    function task(t: api.TaskRow): Hit {
      const date = t.dueDate || t.planStart;
      return {
        key: t.id, title: t.title, color: t.listName ? t.listColor : "var(--rest)", done: t.completed,
        note: [t.listName, t.completed ? tr("已完成") : date && md(date)].filter(Boolean).join(" · "), act: () => library.select(t.id),
      };
    }
  }, [words, found, library.all]);
  const pick = (hit?: Hit) => { if (!hit) return; close(); hit.act(); };
  function keys(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && hits.length) {
      const next = (chosen + step + hits.length) % hits.length;
      choose(next);
      list.current?.children[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") pick(hits[chosen]);
    else return;
    e.preventDefault();
  }
  return <dialog ref={dialog} className="z-search" aria-label={tr("搜索")} onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => { if (e.target === dialog.current) close(); }}>
    <label className="z-find"><I name="Search" size={17} />
      <input autoFocus value={text} onChange={e => type(e.target.value)} onKeyDown={keys} role="combobox" aria-expanded aria-controls="z-hits"
        aria-activedescendant={hits[chosen] && "z-hit-" + chosen} aria-label={tr("搜索")} placeholder={tr("搜索任务、备注和项目")} />
      <kbd>Esc</kbd>
    </label>
    <div className="z-hits" id="z-hits" role="listbox" ref={list}>
      {hits.map((hit, i) => <button type="button" key={hit.key} id={"z-hit-" + i} role="option" aria-selected={i === chosen} tabIndex={-1}
        onPointerMove={() => choose(i)} onClick={() => pick(hit)}>
        <Dot color={hit.color} /><span className={"clip" + (hit.done ? " strike" : "")}>{hit.title}</span><small>{hit.note}</small>
      </button>)}
    </div>
    {!hits.length && (words ? found : true) && <p>{tr(words ? "没有匹配的任务或项目" : "输入文字开始搜索")}</p>}
  </dialog>;
}
