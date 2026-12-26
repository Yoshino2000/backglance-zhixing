// Months and weeks. The month shows dates, the week shows times.
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from "react";
import type { TaskRow } from "../../src/api";
import { CalendarPicker } from "../../src/CalendarPicker";
import { useCalendars } from "../../src/calendarPreferences";
import { date, days, md, month, move, overdue, week, weekday, ym } from "../../src/lib/dates";
import { displayTime } from "../../src/lib/regional";
import { eventKinds, type CalendarTarget } from "../../src/lib/userCalendars";
import { tr } from "../../src/locale";
import { Dot, I, IconBtn } from "../../src/ui";
import type { Go } from "./App";
import { useLibrary } from "./library";
import { Popover, recall, remember, spotOf, weekText, type Spot } from "./parts";
import { weekEvents, type Entry } from "./plans";
import { QuickAdd, WeekGrid } from "./WeekGrid";

const CalendarManager = lazy(async () => ({ default: (await import("../../src/CalendarManager")).CalendarManager }));
type View = "month" | "week";
export const DRAG = "application/x-zhixing";

/** The name of a holiday, solar term or own event beside the day of the month. */
export function Mark({ day }: { day: string }) {
  const mark = useCalendars().markFor(day);
  if (!mark) return null;
  const { kind, custom: [own], custom } = mark;
  return <span className={"cal-mark " + kind + (mark.jpTitle && mark.localTitle ? " shared" : "")}>
    {kind === "jp" ? <><span className="jp-compact">{mark.jpLabel}</span><span className="jp-name">{mark.jpName}</span></>
      : kind !== "custom" && mark.label !== mark.flag && <span>{mark.label}</span>}
    {mark.flag && <strong>{mark.flag}</strong>}
    {mark.jpTitle && mark.localTitle && <em>{mark.jpLabel}</em>}
    {own && <span className="clip own" style={{ "--event-color": own.color } as CSSProperties}>{own.event.name}{custom.length > 1 && " +" + (custom.length - 1)}</span>}
  </span>;
}
/** Colour of a plan, a deadline or a reminder. */
export const inkOf = (t: TaskRow, kind: Entry["kind"]) => t.completed ? "var(--muted)" : kind === "alert" ? "var(--green)"
  : kind === "due" ? overdue(t) ? "var(--danger)" : "var(--orange)" : t.listName ? t.listColor : "var(--primary)";

const kindName = { plan: "计划", due: "截止", alert: "提醒", repeat: "重复" } as const;
export const kindIcon = { plan: "CalendarDays", due: "Flag", alert: "Bell", repeat: "Repeat2" } as const;

export function CalendarPage({ go }: { go: Go }) {
  const library = useLibrary(), { today } = library;
  const [view, setView] = useState<View>(() => recall("calendar.view") ?? "month"), [day, select] = useState(today);
  const [filter, filterBy] = useState(""), [finished, show] = useState(() => recall<boolean>("calendar.done") ?? true);
  const [opened, open] = useState<{ day: string; spot: Spot }>(), [adding, add] = useState<{ day: string; spot: Spot }>();
  const [manager, manage] = useState<CalendarTarget>();
  const tasks = useMemo(() => library.all.filter(t => (!filter || t.listId === filter) && (finished || !t.completed)), [library.all, filter, finished]);
  const weekly = view === "week", first = weekly ? week(day) : week(month(day, 0));
  const step = (n: number) => select(weekly ? move(day, 7 * n) : month(day, n));
  const last = move(first, 6);
  const now = weekly ? first <= today && today <= last : day.slice(0, 7) === today.slice(0, 7);
  const choose = (next: View) => { setView(next); remember("calendar.view", next); };

  return <div className="z-page z-calendar">
    <header className="z-head">
      <div className="z-when">
        <h1>{weekly ? weekText(first, last) : ym(day)}</h1>
        <IconBtn label={tr("上一页")} name="ChevronLeft" onClick={() => step(-1)} />
        <button type="button" className="btn small" disabled={now} onClick={() => select(today)}>{tr(weekly ? "本周" : "本月")}</button>
        <IconBtn label={tr("下一页")} name="ChevronRight" onClick={() => step(1)} />
      </div>
      <div className="z-filters">
        <select aria-label={tr("项目筛选")} value={filter} onChange={e => filterBy(e.target.value)}>
          <option value="">{tr("所有任务")}</option>
          {library.lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <IconBtn name={finished ? "Eye" : "EyeOff"} size={16} active={!finished} label={tr(finished ? "隐藏已完成" : "显示已完成")}
          onClick={() => { show(!finished); remember("calendar.done", !finished); }} />
        <CalendarPicker manage={manage} settings={() => go({ page: "settings" })} />
        <div className="seg" role="group" aria-label={tr("视图")}>
          {([["month", "月"], ["week", "周"]] as const).map(([key, label]) => <button type="button" key={key}
            className={view === key ? "current" : ""} aria-pressed={view === key} onClick={() => choose(key)}>{tr(label)}</button>)}
        </div>
      </div>
    </header>
    {weekly ? <WeekGrid first={first} tasks={tasks} filter={filter} openDay={(day, spot) => open({ day, spot })} go={go} />
      : <Month first={first} day={day} tasks={tasks} openDay={(day, spot) => open({ day, spot })} add={(day, spot) => add({ day, spot })} />}
    {opened && <DayPopover {...opened} tasks={tasks} go={go} manage={manage} close={() => open(undefined)}
      add={() => { open(undefined); add(opened); }} />}
    {adding && <QuickAdd day={adding.day} spot={adding.spot} listId={filter} close={() => add(undefined)} />}
    {manager && <Suspense fallback={null}><CalendarManager initial={manager} day={day} close={() => manage(undefined)} /></Suspense>}
  </div>;
}

function Month({ first, day, tasks, openDay, add }: {
  first: string; day: string; tasks: TaskRow[]; openDay: (day: string, spot: Spot) => void; add: (day: string, spot: Spot) => void;
}) {
  const library = useLibrary(), { today } = library, { markFor } = useCalendars();
  const grid = useRef<HTMLDivElement>(null), click = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [height, measure] = useState(90), [hover, over] = useState("");
  const weeks = Math.ceil(days(first, month(day, 1)) / 7);
  useEffect(() => {
    const el = grid.current!, size = new ResizeObserver(() => measure(el.clientHeight / weeks));
    size.observe(el);
    return () => size.disconnect();
  }, [weeks]);
  useEffect(() => () => clearTimeout(click.current), []);
  function drop(to: string, payload: string) {
    over("");
    const [id, kind, anchor] = payload.split("|"), t = tasks.find(t => t.id === id);
    if (!t || t.repeatRule) return;
    if (kind === "due") library.patch(id, { dueDate: to });
    else if (kind === "alert") { if (t.remindAt && t.advance < 0) library.patch(id, { remindAt: to + t.remindAt.slice(10) }); }
    else {
      const start = t.planStart ? move(t.planStart, days(anchor, to)) : to;
      library.patch(id, { planStart: start, planEnd: t.planStart && t.planEnd ? move(start, days(t.planStart, t.planEnd)) : start });
    }
  }
  const target = (day: string) => ({
    onDragOver: (e: DragEvent) => { if (e.dataTransfer.types.includes(DRAG)) { e.preventDefault(); over(day); } },
    onDrop: (e: DragEvent) => { e.preventDefault(); drop(day, e.dataTransfer.getData(DRAG)); },
  });
  return <div className="z-month">
    <div className="z-weekdays">{Array.from({ length: 7 }, (_, i) => <span key={i}>{weekday(move(first, i))}</span>)}</div>
    <div className="z-weeks" ref={grid} style={{ gridTemplateRows: `repeat(${weeks}, minmax(76px, 1fr))` }}>
      {Array.from({ length: weeks }, (_, i) => {
        const start = move(first, i * 7), events = weekEvents(tasks, start), lanes = events.reduce((n, e) => Math.max(n, e.lane + 1), 0);
        // As many as fit below the date. When there are more, the last line says so
        const fit = Math.floor((height - 28) / 21), most = lanes <= fit ? lanes : Math.max(1, Math.floor((height - 43) / 21));
        return <div className="z-week-row" key={start}>
          {Array.from({ length: 7 }, (_, j) => {
            const at = move(start, j), hidden = events.filter(e => e.lane >= most && e.col <= j && j < e.col + e.span).length;
            return <button type="button" key={at} {...target(at)} aria-label={md(at) + " " + weekday(at) + (markFor(at) ? " " + markFor(at)!.title : "")}
              className={"z-cell" + (at === today ? " today" : "") + (at === hover ? " over" : "") + (at.slice(0, 7) !== day.slice(0, 7) ? " dim" : "")
                + ([0, 6].includes(date(at).getDay()) ? " weekend" : "")}
              onClick={e => {
                const spot = spotOf(e.currentTarget);
                clearTimeout(click.current);
                if (e.detail > 1) add(at, spot);
                else click.current = setTimeout(() => openDay(at, spot), e.detail ? 220 : 0);
              }}>
              <span className="z-date"><b>{date(at).getDate()}</b><Mark day={at} /></span>
              {hidden > 0 && <small>{tr("还有 {n} 项").replace("{n}", String(hidden))}</small>}
            </button>;
          })}
          {events.filter(e => e.lane < most).map(({ task: t, kind, col, span, lane, later }) => {
            const time = kind === "plan" ? span === 1 && t.planFrom : kind === "due" ? t.dueTime : t.remindAt?.slice(11, 16);
            return <button type="button" key={t.id + kind + col} className={"z-event " + kind + (t.completed ? " done" : "") + (later ? " later" : "")}
              style={{ "--ink": inkOf(t, kind), left: col / 7 * 100 + "%", width: span / 7 * 100 + "%", top: 27 + lane * 21 } as CSSProperties}
              title={t.title + " · " + tr(kindName[kind])}
              draggable={!t.repeatRule && (kind !== "alert" || t.advance < 0)}
              onDragStart={e => {
                const box = e.currentTarget.getBoundingClientRect(), grabbed = move(start, col + Math.floor(span * (e.clientX - box.left) / box.width));
                e.dataTransfer.setData(DRAG, t.id + "|" + kind + "|" + grabbed);
              }}
              onDragEnd={() => over("")} onClick={() => library.select(t.id)}
              {...(span === 1 ? target(move(start, col)) : {})}>
              <span>{kind !== "plan" && <I name={kindIcon[kind]} size={11} />}{time && <time>{displayTime(time)}</time>}{t.title}</span>
            </button>;
          })}
        </div>;
      })}
    </div>
  </div>;
}

/** Everything about one day. */
function DayPopover({ day, spot, tasks, go, manage, add, close }: {
  day: string; spot: Spot; tasks: TaskRow[]; go: Go; manage: (target: CalendarTarget) => void; add: () => void; close: () => void;
}) {
  const library = useLibrary(), { markFor, custom, busy, failed } = useCalendars(), mark = markFor(day);
  const timeOf = (t: TaskRow) => (t.repeatRule ? t.remindAt?.slice(11, 16) : (t.planStart === day && t.planFrom) || (t.dueDate === day && t.dueTime)) || "";
  const here = days(week(day), day), ids = new Set(weekEvents(tasks, week(day)).filter(e => e.col <= here && here < e.col + e.span).map(e => e.task.id));
  const rows = tasks.filter(t => ids.has(t.id)).sort((a, b) => Number(a.completed) - Number(b.completed) || timeOf(a).localeCompare(timeOf(b)));
  return <Popover spot={spot} label={md(day)} close={close} className="z-daybox">
    <b>{md(day)} <span>{weekday(day)}</span></b>
    {mark?.localTitle && <small className={"day-mark " + mark.kind}>{mark.localTitle}</small>}
    {mark?.jpTitle && <small className="day-mark jp">{mark.jpTitle}</small>}
    {mark?.custom.map(({ calendarId, calendarName, color, event }) => <button type="button" className="z-own" key={calendarId + event.id}
      onClick={() => { close(); manage({ screen: "event", id: calendarId, event }); }}>
      <Dot color={color} /><span className="clip">{event.name}</span><small>{calendarName} · {tr(eventKinds[event.kind])}</small>
    </button>)}
    <div className="z-options">
      {rows.map(t => <button type="button" key={t.id} onClick={() => { close(); library.select(t.id); }}>
        <Dot color={t.listName ? t.listColor : "var(--rest)"} /><span className={"clip" + (t.completed ? " strike" : "")}>{t.title}</span><small>{displayTime(timeOf(t))}</small>
      </button>)}
      {!rows.length && <p>{tr("这一天暂无安排")}</p>}
    </div>
    <div className="z-acts">
      <button type="button" className="btn small primary" onClick={add}>{tr("添加任务")}</button>
      <button type="button" className="btn small" disabled={busy || failed} onClick={() => { close(); manage({ screen: "event", id: custom.find(c => c.visible)?.id }); }}>{tr("添加日程")}</button>
      {day <= library.today && <button type="button" className="btn small" onClick={() => { close(); go({ page: "review", date: day }); }}>{tr("回看")}</button>}
    </div>
  </Popover>;
}
