// The first page: what to do today, and what the day has held so far.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { Composer } from "../../src/Editor";
import { useCalendars } from "../../src/calendarPreferences";
import type { TaskRow as Task } from "../../src/api";
import { deadlineDate, md, occurs, overdue, weekday } from "../../src/lib/dates";
import { completedOn } from "../../src/lib/report";
import { displayTime } from "../../src/lib/regional";
import { tr } from "../../src/locale";
import { Empty, I } from "../../src/ui";
import { VirtualList } from "../../src/VirtualList";
import { lengthText } from "../../src/lib/length";
import { total, useDays, usePermissions, type DaysState } from "./days";
import { useLibrary } from "./library";
import { duration, recall, remember, useWide, withDate } from "./parts";
import { expected, leftToday, plansOn } from "./plans";
import { Picked } from "./Records";
import { partsOf, ShareList, Stack, Sum } from "./Share";
import { FinishedAt, Section, TaskRow } from "./TaskRow";
import { Timeline, type Pick } from "./Timeline";
import { useTiming } from "./timing";
import type { Go } from "./App";

/** Tasks with a time today come first, in the order of the day. */
function timeToday(t: Task, today: string): string {
  if (!t.repeatRule && t.planStart === today && t.planFrom) return t.planFrom;
  if (t.dueDate === today && t.dueTime) return t.dueTime;
  return t.repeatRule && t.remindAt?.startsWith(today) ? t.remindAt.slice(11, 16) : "99";
}
/** Why a task could belong to today. */
function reason(t: Task, today: string, left: ReadonlySet<string>): [number, string, string?] | undefined {
  if (overdue(t)) return [0, withDate("已逾期，{date} 截止", md(deadlineDate(t)!)), "danger"];
  if (deadlineDate(t) === today) return [1, tr("今天截止") + (t.dueTime ? " " + displayTime(t.dueTime) : ""), "orange"];
  if (!t.repeatRule && occurs(t, today) && t.planStart) return [2, tr("计划在今天")];
  if (t.remindAt?.startsWith(today)) return [3, tr("今天提醒") + " " + displayTime(t.remindAt.slice(11, 16))];
  if (left.has(t.id)) return [4, tr("上次没做完")];
}

export function Today({ go }: { go: Go }) {
  const library = useLibrary(), { open, done, today, minute, data } = library, state = useDays(today, today), timing = useTiming();
  const { markFor } = useCalendars(), mark = markFor(today), wide = useWide(760);
  const [left, leave] = useState<ReadonlySet<string>>(new Set());
  const [hidden, hide] = useState<{ done?: boolean; more?: boolean }>(() => recall("today.folded") ?? {});
  const fold = (key: "done" | "more") => {
    const next = { ...hidden, [key]: !hidden[key] };
    hide(next);
    remember("today.folded", next);
  };
  useEffect(() => {
    let live = true;
    void invoke<string[]>("left_over").then(ids => { if (live) leave(new Set(ids)); }, () => {});
    return () => { live = false; };
  }, [data]);

  const rows = useMemo(() => open.filter(t => t.inToday)
    .map((task, i) => ({ task, i, at: timeToday(task, today) })).sort((a, b) => a.at.localeCompare(b.at) || a.i - b.i).map(r => r.task), [open, today]);
  const finished = useMemo(() => completedOn(done, today), [done, today]);
  const waiting = useMemo(() => open.filter(t => !t.inToday).flatMap(task => {
    const why = reason(task, today, left);
    return why ? [{ id: task.id, task, why }] : [];
  }).sort((a, b) => a.why[0] - b.why[0] || b.task.importance - a.task.importance), [open, today, left, minute]);
  const behind = open.filter(t => !t.inToday && left.has(t.id)).map(t => t.id);
  const planned = rows.filter(expected), now = state.days[0].tally.tasks;
  const ahead = Math.round(planned.reduce((n, t) => n + leftToday(t, today, timing.timeOf(t.id), now[t.id] ?? 0), 0) / 60);

  return <div className="z-page z-today">
    <header className="z-head">
      <div>
        <h1>{md(today)} <span>{weekday(today)}</span></h1>
        {mark?.title && <p>{mark.title}</p>}
      </div>
    </header>
    <div className="z-columns">
      <div className="z-main">
        <Composer lists={library.lists} taskRecognition={library.recognition} save={library.creator({ today: true })}
          draft={recall<string>("draft") ?? ""} keep={text => remember("draft", text)} />
        {!wide && <Day go={go} state={state} brief />}
        <Section title={tr("要做")} count={rows.length} aside={ahead > 0 && <small className="z-ahead"
          title={tr("按预计用时减去已经用的时间。没写预计用时的按计划的起止时间算，要做几天的平分到剩下的每一天。")
            + (planned.length < rows.length ? "\n" + tr("有 {n} 项不知道要多久，没有算进去。").replace("{n}", String(rows.length - planned.length)) : "")}>
          {tr("预计还要 {time}").replace("{time}", lengthText(ahead))}</small>}>
          <VirtualList items={rows} estimatedHeight={48} renderItem={t => <TaskRow key={t.id} task={t} day={today} />} />
          {!rows.length && <Empty icon={finished.length ? "CircleCheck" : "Sun"}
            title={tr(finished.length ? "今天的任务都做完了" : "今天还没有任务")}
            sub={finished.length ? undefined : tr(waiting.length ? "可以从下面选几项，或在上面直接写。" : "在上面写下要做的事，按回车添加。")} />}
        </Section>
        {!!finished.length && <Section title={tr("已完成")} count={finished.length} folded={hidden.done} fold={() => fold("done")}>
          <VirtualList items={finished} estimatedHeight={48} renderItem={t =>
            <TaskRow key={t.id} task={t} note={<FinishedAt task={t} time />} />} />
        </Section>}
        {!!waiting.length && <Section title={tr("待加入今天")} count={waiting.length} folded={hidden.more} fold={() => fold("more")}
          aside={behind.length > 1 && <button type="button" className="link" onClick={() => library.patchAll(behind, { inToday: true }, { inToday: false }, tr("已加入 {n} 项").replace("{n}", String(behind.length)))}>
            <I name="Plus" size={13} />{tr("加入上次没做完的 {n} 项").replace("{n}", String(behind.length))}</button>}>
          <VirtualList items={waiting} estimatedHeight={48} renderItem={({ task, why: [, text, tone] }) =>
            <TaskRow key={task.id} task={task} note={<span className={tone}>{text}</span>} action={
              <button type="button" className="btn small" onClick={() => library.patch(task.id, { inToday: true })}>
                <I name="Plus" size={13} />{tr("加入")}
              </button>} />} />
        </Section>}
      </div>
      {wide && <Day go={go} state={state} />}
    </div>
  </div>;
}

/** The day so far, beside the list. `brief`: one line above it, when there is no room beside. */
function Day({ go, state: { days: [day], logs, links, ready }, brief = false }: { go: Go; state: DaysState; brief?: boolean }) {
  const library = useLibrary(), { today } = library;
  const allowed = usePermissions();
  const [picked, pick] = useState<Pick>();
  const parts = partsOf(day.tally, library), spent = total(day.tally);
  const open = () => go({ page: "review", date: today });
  if (brief) return <button type="button" className="z-brief" onClick={open}>
    <span>{tr("今天的记录")}</span>
    <b>{duration(spent)}</b>
    <Stack parts={parts} />
    <I name="ChevronRight" size={15} />
  </button>;
  const empty = ready && !day.record && !logs.length && !plansOn(today, library.all).length;
  return <aside className="z-card z-day">
    <header>
      <h2>{tr("今天的记录")}</h2>
      <button type="button" className="link" onClick={open}>{tr("回看")}<I name="ChevronRight" size={13} /></button>
    </header>
    {spent >= 60 && <div className="z-sum">
      <Sum tally={day.tally} parts={parts} />
      <ShareList parts={parts} most={parts.length > 5 ? 4 : 5} open={id => go({ page: "projects", id })} />
    </div>}
    {empty ? <p>{tr(allowed && !allowed.includes("focus.changed")
      ? "没有允许知行读取正在使用的应用，这里只显示计划和计时。"
      : "计划了时间的任务、计时和电脑活动会按时间排在这里。")}</p>
      : <Timeline day={day} logs={logs} tasks={library.all} hour={36} compact
          pick={what => "plan" in what ? library.select(what.plan.id) : pick(what)} />}
    {picked && <Picked what={picked} day={day} links={links} close={() => pick(undefined)} />}
  </aside>;
}
