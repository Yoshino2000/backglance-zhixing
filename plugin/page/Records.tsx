// Looking at, adding and moving recorded time.
import { useMemo, useState } from "react";
import * as api from "../../src/api";
import { md } from "../../src/lib/dates";
import { tr } from "../../src/locale";
import { Dot, I, IconBtn, Modal } from "../../src/ui";
import { appsDuring } from "../backend/activity";
import type { Links } from "../backend/links";
import type { LogRow, Span } from "../backend/state";
import { total } from "../backend/timing";
import { RUNNING, type Day } from "./days";
import { useLibrary } from "./library";
import { LinkPopover, ruleText } from "./Links";
import { duration, Popover, range, Swatch, wall, type Spot } from "./parts";
import { at } from "./plans";
import type { Pick } from "./Timeline";
import { useTiming } from "./timing";

/** Asks which task a stretch of time, or an existing record, belongs to. */
export type Ask = { date: string; span: Span } | { log: LogRow };

export function RecordDialog({ ask, taskId, close }: {
  ask: Ask;
  /** Time for this task: only the time is asked. */
  taskId?: string; close: () => void;
}) {
  const library = useLibrary(), timing = useTiming();
  const moving = "log" in ask ? ask.log : undefined;
  const [from, setFrom] = useState("span" in ask ? wall(ask.span[0]) : ""), [until, setUntil] = useState("span" in ask ? wall(ask.span[1]) : "");
  const [date, setDate] = useState("date" in ask ? ask.date : ""), [text, type] = useState(""), [listId, into] = useState(""), [busy, wait] = useState(false);
  const span: Span | null = date && from && until ? [at(date, from), at(date, until)] : null;
  // The seconds of the stretch that was clicked are kept while its minutes are not changed
  if (span && "span" in ask && date === ask.date) {
    if (from === wall(ask.span[0])) span[0] = ask.span[0];
    if (until === wall(ask.span[1])) span[1] = ask.span[1];
  }
  const problem = moving ? "" : !span || span[1] <= span[0] ? tr("结束时间需要晚于开始时间。")
    : span[1] * 1000 > Date.now() + 60_000 ? tr("还没有到这个时间。") : "";
  const title = text.trim();
  const found = useMemo(() => {
    if (taskId) return [];
    const words = title.toLocaleLowerCase(), limit = Date.now() - 21 * 86_400_000;
    const tasks = [...library.open, ...library.done.filter(t => t.completedAt && Date.parse(t.completedAt) > limit)]
      .filter(t => t.id !== moving?.taskId && (!words || (t.title + " " + t.listName).toLocaleLowerCase().includes(words)));
    const rank = (t: api.TaskRow) => (t.completed ? 4 : 0) - (t.inToday ? 2 : 0) - (timing.running?.taskId === t.id ? 1 : 0);
    return tasks.sort((a, b) => rank(a) - rank(b)).slice(0, 40);
  }, [taskId, title, library.open, library.done]);

  async function save(command: string, args: Record<string, unknown>, undo: (log: LogRow) => Promise<unknown>) {
    if (busy || problem) return;
    wait(true);
    const log = await timing.send<LogRow>(command, args);
    wait(false);
    if (!log) return;
    close();
    if (command === "log_new") await library.refresh().catch(library.failed);
    const kept = total(log.spans), cut = !moving && !!span && kept < span[1] - span[0];
    library.notify(tr(cut ? "已记录 {time}，其余时间已记在其他任务上" : "已记录 {time}").replace("{time}", duration(kept)), () => void undo(log));
  }
  const choose = (id: string) => moving
    ? save("log_move", { id: moving.id, taskId: id }, () => timing.send("log_move", { id: moving.id, taskId: moving.taskId }))
    : save("log_add", { taskId: id, from: span![0], until: span![1] }, log => timing.send("log_remove", { id: log.id }));
  const create = () => save("log_new", { title, listId: listId || undefined, from: span![0], until: span![1] }, async log => {
    await timing.send("log_remove", { id: log.id });
    await library.run(() => api.deleteTask(log.taskId));
  });

  return <Modal title={tr(moving ? "改到别的任务" : taskId ? "补记时间" : "记到任务")} className="z-record" close={() => { if (!busy) close(); }}>
    {!moving && <div className="z-span">
      <input type="date" aria-label={tr("日期")} value={date} max={library.today} onChange={e => setDate(e.target.value)} />
      <input type="time" aria-label={tr("开始")} value={from} onChange={e => setFrom(e.target.value)} />
      <span>–</span>
      <input type="time" aria-label={tr("结束")} value={until} onChange={e => setUntil(e.target.value)} />
      <small className={problem ? "danger" : ""} role={problem ? "alert" : undefined}>{problem || duration(span![1] - span![0])}</small>
    </div>}
    {!taskId && <>
      <label className="z-find"><I name="Search" size={15} />
        <input autoFocus value={text} maxLength={300} onChange={e => type(e.target.value)}
          aria-label={tr("查找任务")} placeholder={tr(moving ? "查找任务" : "查找任务，或写下做了什么")} />
      </label>
      <div className="z-options scroll">
        {found.map(t => <button type="button" key={t.id} disabled={busy || !!problem} onClick={() => void choose(t.id)}>
          <Dot color={t.listName ? t.listColor : "var(--rest)"} />
          <span className="clip">{t.title}</span>
          <small>{t.completed ? tr("已完成") : t.listName}</small>
        </button>)}
        {!found.length && <p>{tr("没有匹配的任务")}</p>}
      </div>
      {!moving && title && <div className="z-create">
        <span className="clip">{tr("计划外的事：")}<b>{title}</b></span>
        <select aria-label={tr("目标项目")} value={listId} onChange={e => into(e.target.value)}>
          <option value="">{tr("无项目")}</option>
          {library.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button type="button" className="btn primary small" disabled={busy || !!problem} onClick={() => void create()}>{tr("记为已完成")}</button>
      </div>}
    </>}
    {taskId && <div className="actions">
      <button type="button" className="btn" onClick={close}>{tr("取消")}</button>
      <button type="button" className="btn primary" disabled={busy || !!problem} onClick={() => void choose(taskId)}>{tr("保存")}</button>
    </div>}
  </Modal>;
}

/** What was clicked on a timeline. */
export function Picked({ what, day, links, close }: { what: Pick; day: Day; links: Links; close: () => void }) {
  const library = useLibrary(), timing = useTiming();
  const [ask, record] = useState<Ask>(), [linking, link] = useState<Spot>();
  if (ask) return <RecordDialog ask={ask} close={close} />;
  if ("plan" in what) return null;
  const span: Span = [what.from, what.until];
  if ("block" in what) {
    const { block } = what, { category, rule } = block, project = block.project && library.places.get(block.project);
    if (linking) return <LinkPopover app={block.apps[0]?.name ?? ""} category={category} rule={rule} date={day.date} links={links} spot={linking} close={close} />;
    return <Popover spot={what.spot} label={category?.name ?? tr("未分类")} close={close} className="z-picked">
      <b><Swatch color={category?.color} />{category?.name ?? tr("未分类")}</b>
      <small>{range(...span)} · {duration(span[1] - span[0])}</small>
      <Apps list={appsDuring(day.record, [span])} />
      {project && <small>{tr("算在项目")}<Dot color={project.color} /><span className="clip">{project.name}{rule && " · " + ruleText(rule)}</span></small>}
      <div className="z-acts">
        <button type="button" className="btn small primary" onClick={() => record({ date: day.date, span })}>{tr("记到任务…")}</button>
        <button type="button" className="btn small" onClick={() => link(what.spot)}>{tr(project ? "改归项目…" : "归到项目…")}</button>
      </div>
    </Popover>;
  }
  const { log } = what, list = library.places.get(log.listId), known = library.all.some(t => t.id === log.taskId), live = log.id === RUNNING;
  return <Popover spot={what.spot} label={log.title} close={close} className="z-picked">
    <b>{log.title}</b>
    <small>{list && <><Dot color={list.isInbox ? "var(--primary)" : list.color} />{list.name} · </>}{range(...span)} · {duration(span[1] - span[0])}</small>
    <Apps list={appsDuring(day.record, [span])} />
    <div className="z-acts">
      {known && <button type="button" className="btn small" onClick={() => { close(); library.select(log.taskId); }}>{tr("打开任务")}</button>}
      {!live && <>
        <button type="button" className="btn small" onClick={() => record({ log })}>{tr("改到别的任务")}</button>
        <IconBtn name="Trash2" size={15} label={tr("删除这段计时")} onClick={() => { close(); void timing.removeLog(log); }} />
      </>}
    </div>
  </Popover>;
}
function Apps({ list }: { list: { name: string; seconds: number }[] }) {
  if (!list.length) return null;
  return <ul>{list.slice(0, 5).map(a => <li key={a.name}><span className="clip">{a.name}</span><time>{duration(a.seconds)}</time></li>)}</ul>;
}

/** Records of one task, for its details. */
export function LogList({ logs, close }: { logs: readonly LogRow[]; close?: () => void }) {
  const timing = useTiming(), library = useLibrary(), [all, show] = useState(false);
  const rows = all ? logs : logs.slice(0, 4);
  return <ul className="z-logs">
    {rows.map(log => {
      const [start] = log.spans[0], end = log.spans[log.spans.length - 1][1], day = new Date(start * 1000);
      const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
      return <li key={log.id}>
        <span>{date === library.today ? tr("今天") : md(date)} {range(start, end)}</span>
        <time>{duration(total(log.spans))}</time>
        <IconBtn name="X" size={13} label={tr("删除这段计时")} onClick={() => { close?.(); void timing.removeLog(log); }} />
      </li>;
    })}
    {logs.length > rows.length && <li><button type="button" className="link" onClick={() => show(true)}>{tr("显示全部 {n} 次").replace("{n}", String(logs.length))}</button></li>}
  </ul>;
}
