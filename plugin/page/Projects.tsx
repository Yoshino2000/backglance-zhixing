// Projects: how far they are, what is due next, and the time they took.
import { useMemo, useState } from "react";
import * as api from "../../src/api";
import type { ListItem, TaskRow as Task } from "../../src/api";
import { Composer } from "../../src/Editor";
import { ProjectGantt } from "../../src/Gantt";
import { RemoveGroup } from "../../src/GroupActions";
import { lengthText } from "../../src/lib/length";
import { days as daysBetween, deadlineDate, iso, md, mean, month, move, overdue, pretty, week, weekday } from "../../src/lib/dates";
import { moveProject } from "../../src/lib/project";
import { compareTaskOrder } from "../../src/lib/report";
import { tr } from "../../src/locale";
import { Empty, I, Modal } from "../../src/ui";
import { VirtualList } from "../../src/VirtualList";
import { Back, type Go } from "./App";
import { CopyDialog, tableText } from "./CopyDialog";
import { sum, useDays, type Day } from "./days";
import { useLibrary } from "./library";
import { ProjectLinks } from "./Links";
import { Bar, Card, dated, duration, Menu, OpenButton, recall, remember, spotOf, Swatch, Views, weekText, withDate, type MenuItem, type Spot } from "./parts";
import { TaskLine } from "./Share";
import { FinishedAt, Section, StillRow, TaskRow } from "./TaskRow";
import { useTiming } from "./timing";

/** The accent colour is left out: it stands for time without a project. */
const colors = ["#4167d5", "#0e87a8", "#138a66", "#5c8f1f", "#c98a10", "#d9622b", "#cf4058", "#b64a96", "#8a56b8", "#64748b"];
const of = (day: Day, id: string) => { const p = day.tally.projects[id]; return p ? p.timed + p.linked : 0; };

export function Projects({ id, go }: { id?: string; go: Go }) {
  const library = useLibrary(), known = id && [...library.projects, ...library.archived].find(l => l.id === id);
  if (known) return <Project list={known} go={go} />;
  return <Overview go={go} />;
}

function Overview({ go }: { go: Go }) {
  const library = useLibrary(), { projects, archived, all, today } = library;
  const [creating, create] = useState(false), [old, show] = useState(false);
  const first = move(today, -13), { days } = useDays(first, today), monday = week(today);
  const groups = useMemo(() => {
    const byList = new Map<string, Task[]>();
    for (const t of all) { const rows = byList.get(t.listId); if (rows) rows.push(t); else byList.set(t.listId, [t]); }
    return byList;
  }, [all]);
  return <div className="z-page">
    <header className="z-head">
      <div><h1>{tr("项目")}</h1></div>
      <button type="button" className="btn" onClick={() => create(true)}><I name="Plus" size={14} />{tr("新建项目")}</button>
    </header>
    <ul className="z-projects">
      {projects.map(p => {
        const rows = groups.get(p.id) ?? [], open = rows.filter(t => !t.completed), done = rows.length - open.length;
        const late = open.filter(t => overdue(t)).length, next = open.map(deadlineDate).filter((d): d is string => !!d && d >= today).sort()[0];
        const recent = days.map(d => of(d, p.id)), peak = Math.max(3600, ...recent);
        const thisWeek = days.filter(d => d.date >= monday).reduce((n, d) => n + of(d, p.id), 0);
        return <li key={p.id}><button type="button" onClick={() => go({ page: "projects", id: p.id })}>
          <span className="z-name"><Swatch color={p.color} /><b className="clip">{p.name}</b></span>
          <span className="z-progress"><Bar value={rows.length ? mean(rows) / 100 : 0} color={p.color} /><span>{rows.length ? `${done} / ${rows.length}` : tr("还没有任务")}</span></span>
          <span className={"z-next" + (late ? " danger" : "")}>{late ? tr("{n} 项已逾期").replace("{n}", String(late)) : next ? withDate("{date} 截止", pretty(next)) : ""}</span>
          <span className="z-spark" aria-hidden title={tr("近 14 天")}>{recent.map((s, i) => <i key={i} style={{ height: s ? Math.max(8, s / peak * 100) + "%" : 0, background: p.color }} />)}</span>
          <span className="z-week-time">{thisWeek >= 60 ? <><b>{duration(thisWeek)}</b><small>{tr("本周")}</small></> : null}</span>
        </button></li>;
      })}
    </ul>
    {!projects.length && <Empty icon="FolderKanban" title={tr("还没有项目")} sub={tr("用项目把任务分组，也可以看到每个项目用了多少时间。")}>
      <button type="button" className="btn primary" onClick={() => create(true)}>{tr("新建项目")}</button>
    </Empty>}
    {archived.length > 0 && <Section title={tr("已归档")} count={archived.length} folded={!old} fold={() => show(!old)}>
      <ul className="z-projects old">{archived.map(p => <li key={p.id}><button type="button" onClick={() => go({ page: "projects", id: p.id })}>
        <span className="z-name"><Swatch color={p.color} /><b className="clip">{p.name}</b></span><span className="z-progress">{tr("{n} 项任务").replace("{n}", String([...library.data.open, ...library.data.done].filter(t => t.listId === p.id).length))}</span>
      </button></li>)}</ul>
    </Section>}
    {creating && <ProjectDialog close={() => create(false)} done={id => go({ page: "projects", id })} />}
  </div>;
}

type Tab = "tasks" | "chart" | "time";
function Project({ list, go }: { list: ListItem; go: Go }) {
  const library = useLibrary(), { data, today } = library, { archived } = list;
  const [chosen, setTab] = useState<Tab>(() => recall("project.tab") ?? "tasks"), tab = archived && chosen === "chart" ? "tasks" : chosen, [menu, show] = useState<Spot>(), [acting, act] = useState<"edit" | "remove">();
  const [folded, fold] = useState(false);
  const rows = useMemo(() => (archived ? [...data.open, ...data.done] : library.all).filter(t => t.listId === list.id).sort(compareTaskOrder), [data, library.all, list.id, archived]);
  const open = rows.filter(t => !t.completed), done = rows.filter(t => t.completed).sort((a, b) => b.completedAt!.localeCompare(a.completedAt!));
  const next = open.map(deadlineDate).filter((d): d is string => !!d).sort()[0];
  const choose = (next: Tab) => { setTab(next); remember("project.tab", next); };
  const ids = library.projects.map(p => p.id), at = ids.indexOf(list.id);
  const place = (line: number) => {
    const order = moveProject(ids, list.id, line);
    void library.run(() => api.reorderProjects(order, ids));
  };
  return <div className={"z-page" + (tab === "chart" ? " z-chart" : "")}>
    <header className="z-head">
      <div className="z-when">
        <Back label={tr("全部项目")} act={() => go({ page: "projects" })} />
        <Swatch color={list.color} /><h1 className="clip">{list.name}</h1>
      </div>
      <div className="z-filters">
        {rows.length > 0 && <span className="z-far"><Bar value={mean(rows) / 100} color={list.color} />{mean(rows)}%</span>}
        {next && <small className={next < today ? "danger" : ""}>{withDate("{date} 截止", pretty(next))}</small>}
        {archived ? <button type="button" className="btn small" onClick={() => void library.run(() => api.archiveList(list.id, false), tr("已取消归档"))}>
          <I name="ArchiveRestore" size={14} />{tr("取消归档")}</button>
          : <OpenButton name="Ellipsis" label={tr("项目选项")} on={!!menu} open={show} />}
      </div>
    </header>
    <Views label={tr("项目")} value={tab} change={choose}
      options={[["tasks", tr("任务")], ...archived ? [] : [["chart", tr("推进图")] as const], ["time", tr("用时")]]} />
    {tab === "chart" ? <ProjectGantt key={data.boot.workspaceId + list.id} listId={list.id} projectRows={rows} rows={rows}
      rangeKey={"zhixing.gantt." + data.boot.workspaceId + "." + list.id} open={library.select} patch={library.patch} toggle={library.toggle}
      step={(id, p) => void library.editSteps(() => api.editStep(id, p))} reorder={(ids, previous) => library.reorderTasks(list.id, ids, previous)}
      add={() => choose("tasks")} />
      : tab === "time" ? <Time list={list} rows={rows} />
      : <>
        {!archived && <Composer lists={library.lists} initialList={list.id} taskRecognition={library.recognition} save={library.creator({})} />}
        {open.length > 0 && <Section title={tr("未完成")} count={open.length}>
          <VirtualList items={open} estimatedHeight={48} renderItem={t => archived ? <StillRow key={t.id} task={t} /> : <TaskRow key={t.id} task={t} project={false} />} />
        </Section>}
        {done.length > 0 && <Section title={tr("已完成")} count={done.length} folded={folded} fold={() => fold(!folded)}>
          <VirtualList items={done} estimatedHeight={48} renderItem={t => archived ? <StillRow key={t.id} task={t} note={<FinishedAt task={t} />} />
            : <TaskRow key={t.id} task={t} project={false} note={<FinishedAt task={t} />} />} />
        </Section>}
        {!rows.length && <Empty icon="ListTodo" title={tr("这个项目还没有任务")} />}
      </>}
    {menu && <Menu spot={menu} end label={tr("项目选项")} close={() => show(undefined)} items={[
      { text: tr("编辑名称与颜色"), icon: "Palette", act: () => act("edit") },
      { text: tr("上移"), icon: "ArrowUp", disabled: at <= 0, act: () => place(at - 1) },
      { text: tr("下移"), icon: "ArrowDown", disabled: at < 0 || at === ids.length - 1, act: () => place(at + 2) },
      { text: tr("归档项目"), icon: "Archive", act: () => void library.run(() => api.archiveList(list.id, true)).then(ok => {
        if (!ok) return;
        go({ page: "projects" });
        library.notify(tr("已归档"), () => void library.run(() => api.archiveList(list.id, false)));
      }) },
      "line", { text: tr("删除项目"), icon: "Trash2", danger: true, act: () => act("remove") },
    ]} />}
    {acting === "edit" && <ProjectDialog list={list} close={() => act(undefined)} />}
    {acting === "remove" && <RemoveGroup list={list} rows={rows} close={() => act(undefined)} remove={async (trash, expected) => {
      await api.removeList(list.id, trash, expected);
      go({ page: "projects" });
      await library.refresh().catch(library.failed);
      library.notify(tr("项目已删除"), () => void library.run(() => api.restoreList(list.id), tr("项目已恢复")));
    }} />}
  </div>;
}

function ProjectDialog({ list, close, done }: { list?: ListItem; close: () => void; done?: (id: string) => void }) {
  const library = useLibrary(), [name, set] = useState(list?.name ?? ""), [busy, wait] = useState(false);
  const [color, paint] = useState(() => list?.color ?? colors.find(c => !library.projects.some(p => p.color.toLowerCase() === c)) ?? colors[0]);
  const own = !colors.includes(color.toLowerCase());
  async function save() {
    if (!name.trim() || busy) return;
    wait(true);
    let id = list?.id;
    const ok = await library.run(async () => {
      id ??= (await api.createList(name.trim(), color)).id;
      await api.editList(id, name.trim(), color, true);
    });
    wait(false);
    if (!ok) return;
    close();
    done?.(id!);
  }
  return <Modal title={tr(list ? "编辑项目" : "新建项目")} className="listdialog z-newproject" close={() => { if (!busy) close(); }}>
    <input autoFocus value={name} maxLength={80} placeholder={tr("项目名称")} aria-label={tr("项目名称")} onChange={e => set(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} />
    <div className="z-colors" role="radiogroup" aria-label={tr("颜色")}>
      {colors.map(c => <button type="button" key={c} role="radio" aria-checked={c === color.toLowerCase()} aria-label={c} style={{ background: c }} onClick={() => paint(c)}>
        {c === color.toLowerCase() && <I name="Check" size={14} />}</button>)}
      <label className={own ? "on" : ""} title={tr("自选颜色")} style={own ? { background: color } : undefined}>
        <input type="color" value={color} aria-label={tr("自选颜色")} onChange={e => paint(e.target.value)} />{!own && <I name="Palette" size={14} />}
      </label>
    </div>
    <div className="actions">
      <button type="button" className="btn" disabled={busy} onClick={close}>{tr("取消")}</button>
      <button type="button" className="btn primary" disabled={!name.trim() || busy} onClick={() => void save()}>{tr("保存")}</button>
    </div>
  </Modal>;
}

type Range = "4w" | "12w" | "month" | "last" | "year" | "own";
const ranges: [Range, string][] = [["4w", "近 4 周"], ["12w", "近 12 周"], ["month", "本月"], ["last", "上个月"], ["year", "今年"], ["own", "自选时间"]];
/** Those of an archived project end with it. */
const lastRanges: [Range, string][] = [["4w", "最后 4 周"], ["12w", "最后 12 周"], ["own", "自选时间"]];
/** More days than this are drawn as weeks. */
const DAILY = 62;
/** `end`: today, or the day the project was archived. */
function spanOf(range: Range, end: string, own: readonly [string, string]): [first: string, last: string] {
  if (range === "own") return [own[0], own[1]];
  if (range === "last") return [month(end, -1), move(month(end, 0), -1)];
  return [range === "month" ? month(end, 0) : range === "year" ? end.slice(0, 4) + "-01-01" : move(week(end), range === "4w" ? -21 : -77), end];
}

/** What a project took: per day or week, per task and per app, and which apps count for it. */
function Time({ list, rows }: { list: ListItem; rows: Task[] }) {
  const { today } = useLibrary(), timing = useTiming(), end = list.archivedAt ? iso(new Date(list.archivedAt)) : today, choices = list.archived ? lastRanges : ranges;
  const [chosen, choose] = useState<Range>(() => recall("project.range") ?? "4w"), range = choices.some(([key]) => key === chosen) ? chosen : "4w", [menu, open] = useState<Spot>(), [table, copy] = useState("");
  const [own, set] = useState<[string, string]>(() => [month(end, 0), end]), [draft, type] = useState(own);
  const [first, last] = spanOf(range, end, own), { days, logs, links, ready } = useDays(first, last);
  const all = useMemo(() => sum(days), [days]), mine = all.projects[list.id] ?? { timed: 0, linked: 0, apps: {} }, total = mine.timed + mine.linked;
  // The rest of the last week or month is shown empty
  const weekly = days.length > DAILY, until = range === "month" ? move(month(last, 1), -1) : range === "4w" ? move(week(last), 6) : last;
  const bars = useMemo(() => {
    const out: { date: string; label: string; timed: number; linked: number }[] = [];
    for (let date = weekly ? week(first) : first, i = 0; date <= until; date = move(date, weekly ? 7 : 1), i++) {
      const bar = { date, label: weekly ? weekText(date, move(date, 6)) : md(date) + " " + weekday(date), timed: 0, linked: 0 };
      for (const d of weekly ? days.slice(Math.max(0, daysBetween(first, date)), Math.max(0, daysBetween(first, date) + 7)) : days.slice(i, i + 1)) {
        const p = d.tally.projects[list.id];
        bar.timed += p?.timed ?? 0;
        bar.linked += p?.linked ?? 0;
      }
      out.push(bar);
    }
    return out;
  }, [days, weekly, first, until, list.id]);
  const hours = Math.ceil(Math.max(3600, ...bars.map(b => b.timed + b.linked)) / 3600), step = weekly ? Math.ceil(bars.length / 7) : 7;
  const names = new Map(logs.filter(log => log.listId === list.id).map(log => [log.taskId, log.title]));
  const spent = Object.entries(all.tasks).filter(([id, s]) => s >= 60 && names.has(id)).sort((a, b) => b[1] - a[1]);
  const apps = Object.entries(mine.apps).filter(([, s]) => s >= 60).sort((a, b) => b[1] - a[1]);
  const title = range === "own" ? (first === last ? dated(first, today) : dated(first, today) + " – " + dated(last, today)) : tr(choices.find(([key]) => key === range)![1]);
  const wrong = !draft[0] || !draft[1] || draft[0] > draft[1] || draft[1] > today || daysBetween(...draft) > 366;
  return <div className="z-time">
    <Card className="z-range" title={<button type="button" aria-haspopup="menu" onClick={e => open(spotOf(e.currentTarget))}>{title}<I name="ChevronDown" size={14} /></button>}
      aside={<div className="flex"><strong>{duration(total)}</strong>
        <button type="button" className="btn small" disabled={!ready || total < 60} onClick={() => copy(tableOf(list, days, names))}><I name="Copy" size={14} />{tr("复制表格")}</button></div>}>
      <div className="z-bars" role="img" aria-label={title + " " + duration(total)}>
        <span className="z-peak">{tr("{n} 小时").replace("{n}", String(hours))}</span>
        {bars.map((b, i) => {
          const spent = b.timed + b.linked, now = weekly ? b.date <= today && today < move(b.date, 7) : b.date === today;
          return <div key={b.date} className={now ? "today" : b.date > last ? "later" : ""} title={b.label + (spent >= 60 ? " · " + duration(spent) : "")}
            style={!weekly && i && b.date === week(b.date) ? { marginInlineStart: 6 } : undefined}>
            <span><i className="linked" style={{ height: b.linked / hours / 36 + "%", background: list.color }} /><i style={{ height: b.timed / hours / 36 + "%", background: list.color }} /></span>
            {i % step === 0 && <time>{md(b.date)}</time>}
          </div>;
        })}
      </div>
      <div className="z-key"><span><Swatch color={list.color} />{tr("任务计时")} {duration(mine.timed)}</span>
        <span className="linked"><Swatch color={list.color} />{tr("关联的应用")} {duration(mine.linked)}</span></div>
      {ready && !mine.timed && !mine.linked && <p>{tr(list.archived || range !== "4w" ? "这段时间没有记录。" : "还没有时间。给任务计时，或在下面关联这个项目常用的应用。")}</p>}
    </Card>
    <ProjectLinks list={list} links={links} still={list.archived} />
    <div className="z-pair">
      {spent.length > 0 && <Card title={tr("按任务")} aside={<small>{title}</small>}>
        <ul className="z-share">{spent.map(([id, seconds]) => {
          const t = rows.find(t => t.id === id), whole = timing.timeOf(id);
          return <li key={id}><TaskLine id={id}><I name={t?.completed ? "CircleCheck" : "Circle"} size={14} /><span className="clip">{names.get(id)}</span>
            {(!!t?.estimate || whole - seconds >= 60) && <small>{tr("共 {time}").replace("{time}", duration(whole) + (t?.estimate ? " / " + lengthText(t.estimate) : ""))}</small>}
            <time>{duration(seconds)}</time></TaskLine></li>;
        })}</ul>
      </Card>}
      {apps.length > 0 && <Card title={tr("按应用")} aside={<small>{title}</small>}>
        <ul className="z-share">{apps.slice(0, 20).map(([name, seconds]) => <li key={name}><div><span className="clip">{name}</span><time>{duration(seconds)}</time></div></li>)}</ul>
      </Card>}
    </div>
    {menu && <Menu spot={menu} label={tr("时间范围")} close={() => open(undefined)} items={choices.map(([key, text]): MenuItem => ({
      text: tr(text), checked: key === range, ...(key === "own" ? { form: close => <div className="z-menu-date">
        {([0, 1] as const).map(i => <input key={i} type="date" value={draft[i]} max={today} aria-label={tr(i ? "结束日期" : "开始日期")}
          onChange={e => type(i ? [draft[0], e.target.value] : [e.target.value, draft[1]])} />)}
        {wrong && <small className="danger">{tr("请检查起止日期，最长 366 天。")}</small>}
        <button type="button" className="btn small primary" disabled={wrong} onClick={() => { set(draft); choose("own"); close(); }}>{tr("确定")}</button>
      </div> } : { act: () => { choose(key); remember("project.range", key); } }),
    }))} />}
    {table && <CopyDialog content={{ text: table }} close={() => copy("")} />}
  </div>;
}

/** One line for every task and app of every day, for a spreadsheet. `names`: of the project's tasks. */
function tableOf(list: ListItem, days: readonly Day[], names: ReadonlyMap<string, string>): string {
  const rows = days.flatMap(({ date, tally }) => {
    const row = (name: string, kind: string, seconds: number) => {
      const minutes = Math.round(seconds / 60);
      return minutes ? [[date, list.name, name, kind, Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0"), (minutes / 60).toFixed(2)]] : [];
    };
    return [
      ...Object.entries(tally.tasks).flatMap(([id, s]) => names.has(id) ? row(names.get(id)!, tr("任务计时"), s) : []),
      ...Object.entries(tally.projects[list.id]?.apps ?? {}).sort((a, b) => b[1] - a[1]).flatMap(([name, s]) => row(name, tr("关联的应用"), s)),
    ];
  });
  return tableText([[tr("日期"), tr("项目"), tr("任务或应用"), tr("来源"), tr("时长"), tr("小时")], ...rows]);
}
