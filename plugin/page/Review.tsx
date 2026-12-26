// Looking back at a day, a week or a month: what was planned, what was done, and which project the time belongs to.
import { useMemo, useRef, useState } from "react";
import type { TaskRow } from "../../src/api";
import { days as daysBetween, md, month, move, week, weekday, ym } from "../../src/lib/dates";
import { useCalendars } from "../../src/calendarPreferences";
import { tr } from "../../src/locale";
import { I, IconBtn } from "../../src/ui";
import { seconds } from "../backend/timing";
import type { Tally } from "../backend/activity";
import type { Links } from "../backend/links";
import type { Go } from "./App";
import { CopyDialog, type CopyText } from "./CopyDialog";
import { sum, total, useDays, usePermissions, type Day } from "./days";
import { useLibrary, type Library } from "./library";
import { Card, duration, recall, remember, spotOf, Swatch, weekText, withDate, type Spot } from "./parts";
import { at, finishedOn, originOf, undone } from "./plans";
import { LinkPopover } from "./Links";
import { Picked, RecordDialog } from "./Records";
import { partsOf, ShareList, Stack, Sum, TaskLine } from "./Share";
import { Timeline, type Pick } from "./Timeline";

export type View = "day" | "week" | "month";
const words: Record<View, [last: string, now: string, next: string]> = { day: ["前一天", "今天", "后一天"], week: ["上一周", "本周", "下一周"], month: ["上个月", "本月", "下个月"] };

export function Review({ date, view, go }: { date?: string; view?: View; go: Go }) {
  const { today } = useLibrary();
  const [shown, setShown] = useState<View>(view ?? (date ? "day" : recall("review.view") ?? "day")), [day, select] = useState(date ?? today);
  const first = shown === "day" ? day : shown === "week" ? week(day) : month(day, 0), last = shown === "day" ? day : shown === "week" ? move(first, 6) : move(month(day, 1), -1);
  const choose = (next: View) => { setShown(next); remember("review.view", next); };
  const step = (n: number) => select(old => { const next = shown === "month" ? month(old, n) : move(old, shown === "week" ? n * 7 : n); return next > today ? today : next; });
  const latest = last >= today, [before, now, after] = words[shown], top = useRef<HTMLDivElement>(null);
  return <div className="z-page" ref={top}>
    <header className="z-head">
      <div className="z-when">
        <h1>{shown === "month" ? ym(first) : shown === "week" ? weekText(first, last) : <>{md(day)} <span>{weekday(day)}</span></>}</h1>
        <IconBtn name="ChevronLeft" label={tr(before)} onClick={() => step(-1)} />
        <button type="button" className="btn small" disabled={latest} onClick={() => select(today)}>{tr(now)}</button>
        <button type="button" className="icon" disabled={latest} title={tr(after)} aria-label={tr(after)} onClick={() => step(1)}><I name="ChevronRight" /></button>
      </div>
      <div className="seg" role="group" aria-label={tr("视图")}>
        {([["day", "日"], ["week", "周"], ["month", "月"]] as const).map(([key, label]) => <button type="button" key={key} className={shown === key ? "current" : ""}
          aria-pressed={shown === key} onClick={() => choose(key)}>{tr(label)}</button>)}
      </div>
    </header>
    {shown === "day" ? <OneDay key={day} date={day} go={go} />
      : <Period key={first + shown} first={first} last={last} monthly={shown === "month"} go={go} open={d => { select(d); choose("day"); top.current!.closest("main")!.scrollTo(0, 0); }} />}
  </div>;
}

function OneDay({ date, go }: { date: string; go: Go }) {
  const library = useLibrary(), { today } = library, { days: [day], logs, links, ready } = useDays(date, date), allowed = usePermissions();
  const [picked, pick] = useState<Pick>(), [adding, add] = useState(false), [copy, show] = useState<CopyText>();
  const { markFor } = useCalendars(), mark = markFor(date);
  const parts = partsOf(day.tally, library);
  const finished = useMemo(() => library.past.filter(t => finishedOn(t) === date), [library.past, date]);
  const blind = !!allowed && !allowed.includes("focus.changed"), now = seconds();
  return <div className="z-columns z-review">
    <section className="z-card z-long">
      <header>
        <h2>{tr("时间轴")}{mark?.title && <small>{mark.title}</small>}</h2>
        <button type="button" className="link" onClick={() => add(true)}><I name="Plus" size={14} />{tr("补记时间")}</button>
      </header>
      {ready && !day.record && <p>{tr(blind ? "没有允许知行读取正在使用的应用，这里只显示计划和计时。"
        : date === today ? "还没有活动记录。开始使用电脑后，会按时间排在这里。" : "这一天没有活动记录。知行只记录安装之后的活动。")}</p>}
      <Timeline day={day} logs={logs} tasks={library.all} hour={56} pick={what => "plan" in what ? library.select(what.plan.id) : pick(what)} />
    </section>
    <div className="z-aside">
      <Card title={tr("时间去向")} aside={<button type="button" className="icon" title={tr("复制为文字")} aria-label={tr("复制为文字")}
        onClick={() => show({ text: dayText(day, finished, library), hint: tr("复制后可以粘贴到日报、周报或聊天里。") })}><I name="Copy" size={15} /></button>}>
        <div className="z-sum"><Sum tally={day.tally} parts={parts} /></div>
        {parts.length > 0 ? <ShareList parts={parts} open={id => go({ page: "projects", id })} /> : ready && <p>{tr("这一天没有记录到时间。")}</p>}
      </Card>
      <Loose tally={day.tally} date={date} links={links} />
      {finished.length > 0 && <Card title={tr("完成的任务")} aside={<span className="badge">{finished.length}</span>}>
        <ul className="z-share">{finished.map(t => <li key={t.id}><TaskLine id={t.id}>
          <I name="CircleCheck" size={14} /><span className="clip">{t.title}</span>{day.tally.tasks[t.id] >= 60 && <time>{duration(day.tally.tasks[t.id])}</time>}
        </TaskLine></li>)}</ul>
      </Card>}
    </div>
    {picked && <Picked what={picked} day={day} links={links} close={() => pick(undefined)} />}
    {adding && <RecordDialog close={() => add(false)}
      ask={{ date, span: date === today ? [Math.max(at(date, "00:00"), now - 1800), now] : [at(date, "09:00"), at(date, "10:00")] }} />}
    {copy && <CopyDialog content={copy} close={() => show(undefined)} />}
  </div>;
}

/** Time in apps that count for no project yet. */
function Loose({ tally, date, links }: { tally: Tally; date: string; links: Links }) {
  const [all, more] = useState(false), [linking, link] = useState<{ item: Tally["loose"][number]; spot: Spot }>();
  const items = tally.loose.filter(l => l.seconds >= 60 && (l.app || l.category));
  if (!items.length) return null;
  return <Card title={tr("未归到项目")}>
    <ul className="z-share">{(all ? items : items.slice(0, 6)).map(item => <li key={item.app + "|" + item.category?.id}>
      <button type="button" title={tr("归到项目")} onClick={e => link({ item, spot: spotOf(e.currentTarget) })}>
        <Swatch color={item.category?.color} /><span className="clip">{item.app || item.category!.name}{item.app && item.category && <small>{item.category.name}</small>}</span>
        <time>{duration(item.seconds)}</time><I name="FolderInput" size={14} />
      </button></li>)}
    </ul>
    {items.length > 6 && <button type="button" className="link" onClick={() => more(!all)}>{all ? tr("收起") : tr("显示全部 {n} 项").replace("{n}", String(items.length))}</button>}
    {linking && <LinkPopover app={linking.item.app} category={linking.item.category} date={date} links={links} spot={linking.spot} close={() => link(undefined)} />}
  </Card>;
}

/** A week or a month. */
function Period({ first, last, monthly, go, open }: { first: string; last: string; monthly: boolean; go: Go; open: (date: string) => void }) {
  const library = useLibrary(), { today } = library, { days, links, picked, ready } = useDays(first, last);
  const [copy, show] = useState<CopyText>();
  const all = sum(days), parts = partsOf(all, library);
  const finished = useMemo(() => library.past.filter(t => { const d = finishedOn(t); return d >= first && d <= last; })
    .sort((a, b) => a.completedAt!.localeCompare(b.completedAt!)), [library.past, first, last]);
  const left = undone([...library.open, ...library.past], picked, first, last, today), when = (d: string) => (monthly ? md(d) : weekday(d));
  const planned = (d: string) => withDate("原定 {date}", when(d));
  const origin = (t: TaskRow) => {
    const from = originOf(t, picked, first, last);
    return from === "new" ? tr("计划外") : from && withDate("原定 {date}", md(from));
  };
  return <div className="z-stackup">
    <Card title={tr("每天")} aside={<div className="flex"><strong>{duration(total(all))}</strong>
      <button type="button" className="btn small" onClick={() => show({ text: periodText(monthly ? ym(first) : weekText(first, last), all, finished, left, library, when, planned, origin), hint: tr("复制后可以粘贴到日报、周报或聊天里。") })}>
        <I name="Copy" size={14} />{tr("复制为文字")}</button></div>}>
      {monthly ? <MonthGrid days={days} finished={finished} open={open} /> : <WeekRows days={days} open={open} />}
      {ready && !parts.length && <p>{tr(monthly ? "这个月没有记录到时间。" : "这一周没有记录到时间。")}</p>}
    </Card>
    <div className="z-pair z-period">
      <div className="z-stackup">
        <Card title={tr("时间去向")}>{parts.length > 0 ? <ShareList parts={parts} open={id => go({ page: "projects", id })} /> : <p>{tr("还没有时间")}</p>}</Card>
        {left.length > 0 && <TaskCard title={tr("计划了没做完")} rows={left.map(l => l.task)} tally={all}
          note={(t, i) => [planned(left[i].date), t.completedAt && withDate("{time} 完成", md(finishedOn(t)))].filter(Boolean).join(" · ")} />}
      </div>
      <TaskCard title={tr("完成的任务")} rows={finished} tally={all} note={t => [origin(t), when(finishedOn(t))].filter(Boolean).join(" · ")} empty={tr("还没有完成的任务")} />
    </div>
    <Loose tally={all} date={first} links={links} />
    {copy && <CopyDialog content={copy} close={() => show(undefined)} />}
  </div>;
}

/** Tasks shown before the user asks for more. */
const MANY = 12;
function TaskCard({ title, rows, tally, note, empty }: { title: string; rows: readonly TaskRow[]; tally: Tally; note: (t: TaskRow, i: number) => string; empty?: string }) {
  const [all, more] = useState(false);
  return <Card title={title} aside={<span className="badge">{rows.length}</span>}>
    {rows.length > 0 ? <ul className="z-share">{rows.slice(0, all ? undefined : MANY).map((t, i) => <li key={t.id}><TaskLine id={t.id}>
      <Swatch color={t.listName ? t.listColor : undefined} /><span className="clip">{t.title}</span><small>{note(t, i)}</small>
      {tally.tasks[t.id] >= 60 && <time>{duration(tally.tasks[t.id])}</time>}
    </TaskLine></li>)}</ul> : <p>{empty}</p>}
    {rows.length > MANY && <button type="button" className="link" onClick={() => more(!all)}>{all ? tr("收起") : tr("显示全部 {n} 项").replace("{n}", String(rows.length))}</button>}
  </Card>;
}

function WeekRows({ days, open }: { days: readonly Day[]; open: (date: string) => void }) {
  const library = useLibrary(), { today } = library, lengths = days.map(d => total(d.tally)), longest = Math.max(3600, ...lengths);
  return <div className="z-weekrows">{days.map((d, i) => <button type="button" key={d.date} disabled={d.date > today} className={d.date === today ? "today" : ""} onClick={() => open(d.date)}>
    <span>{weekday(d.date)} <small>{Number(d.date.slice(5, 7))}/{Number(d.date.slice(8))}</small></span>
    <Stack parts={partsOf(d.tally, library)} whole={longest} />
    <time>{lengths[i] >= 60 ? duration(lengths[i]) : ""}</time>
  </button>)}</div>;
}
function MonthGrid({ days, finished, open }: { days: readonly Day[]; finished: readonly TaskRow[]; open: (date: string) => void }) {
  const library = useLibrary(), { today } = library, longest = Math.max(3600, ...days.map(d => total(d.tally))), first = days[0].date;
  const done = new Map<string, number>();
  for (const t of finished) done.set(finishedOn(t), (done.get(finishedOn(t)) ?? 0) + 1);
  return <div>
    <div className="z-weekdays">{Array.from({ length: 7 }, (_, i) => <span key={i}>{weekday(move(week(first), i))}</span>)}</div>
    <div className="z-monthdays">{days.map((d, i) => {
      const spent = total(d.tally), count = done.get(d.date);
      const text = [md(d.date) + " " + weekday(d.date), spent >= 60 && duration(spent), count && tr("完成 {n} 项").replace("{n}", String(count))].filter(Boolean).join(" · ");
      return <button type="button" key={d.date} disabled={d.date > today} className={d.date === today ? "today" : ""} title={text} aria-label={text}
        style={i ? undefined : { gridColumnStart: daysBetween(week(first), first) + 1 }} onClick={() => open(d.date)}>
        <span><b>{Number(d.date.slice(8))}</b>{count && <small><I name="Check" size={11} />{count}</small>}</span>
        <time>{spent >= 3600 ? tr("{n} 小时").replace("{n}", (spent / 3600).toFixed(1).replace(/\.0$/, "")) : spent >= 60 ? duration(spent) : ""}</time>
        <Stack parts={partsOf(d.tally, library)} whole={longest} label="" />
      </button>;
    })}</div>
  </div>;
}

/** Projects with their time and finished tasks. Loose activity stays out: this text is for other people. */
function summary(tally: Tally, finished: readonly TaskRow[], library: Library, note: (t: TaskRow) => string): string[] {
  const lines: string[] = [], ids = new Set([...partsOf(tally, library).flatMap(p => p.project ? [p.project] : []), ...finished.map(t => t.listId)]);
  for (const id of ids) {
    const p = tally.projects[id], spent = p ? p.timed + p.linked : 0;
    lines.push((library.places.get(id)?.name ?? tr("已删除的项目")) + (spent >= 60 ? "　" + duration(spent) : ""));
    for (const t of finished) if (t.listId === id) lines.push("- " + t.title + note(t));
    lines.push("");
  }
  return lines;
}
const inBrackets = (parts: string[]) => { const known = parts.filter(Boolean); return known.length ? tr("（{x}）").replace("{x}", known.join(tr("，"))) : ""; };
const dayText = ({ date, tally }: Day, finished: readonly TaskRow[], library: Library) =>
  [md(date) + " " + weekday(date), "", ...summary(tally, finished, library, t => inBrackets([tally.tasks[t.id] >= 60 ? duration(tally.tasks[t.id]) : ""]))].join("\n").trim();
function periodText(title: string, tally: Tally, finished: readonly TaskRow[], left: readonly { task: TaskRow; date: string }[], library: Library,
  when: (date: string) => string, planned: (date: string) => string, origin: (t: TaskRow) => string): string {
  const spent = (t: TaskRow) => (tally.tasks[t.id] >= 60 ? duration(tally.tasks[t.id]) : "");
  return [title, "", ...summary(tally, finished, library, t => inBrackets([when(finishedOn(t)), origin(t), spent(t)])),
    ...(left.length ? [tr("计划了没做完"), ...left.map(({ task: t, date }) => "- " + t.title + inBrackets([planned(date), spent(t)]))] : [])].join("\n").trim();
}
