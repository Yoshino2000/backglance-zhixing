// A week by the hour. Plans can be moved, resized, and dragged in from the list of tasks without a
// date. A thin strip in each day shows what the time went to.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import type { TaskPatch, TaskRow } from "../../src/api";
import { compareDeadline, date, days, md, move, pretty, weekday } from "../../src/lib/dates";
import { lengthText } from "../../src/lib/length";
import { displayTime } from "../../src/lib/regional";
import { tr } from "../../src/locale";
import { Dot, I } from "../../src/ui";
import { blocks, bounds } from "../backend/activity";
import type { Go } from "./App";
import { inkOf, kindIcon, Mark } from "./Calendar";
import { useDays } from "./days";
import { useLibrary } from "./library";
import { duration, Popover, range, recall, remember, spotAt, spotOf, useWide, type Spot } from "./parts";
import { at, columns, HALF, pieces, planLength, plansOn, weekEvents } from "./plans";
import { hourText, linesIn } from "./Timeline";
import { useTiming } from "./timing";

const HOUR = 44, QUARTER = 900, DAY = 86_400;
const snap = (s: number) => Math.round(s / QUARTER) * QUARTER;
/** Seconds of the day as HH:MM. The day ends at 23:59. */
const text = (s: number) => {
  const m = Math.min(1439, Math.max(0, Math.round(s / 60)));
  return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
};
const inDay = (time: string) => Number(time.slice(0, 2)) * 3600 + Number(time.slice(3, 5)) * 60;

/** Where a task is, or would be: a day of the week, and a time or none. */
type Place = { day: number; from: number | null; until: number };
type Drag = { id: string;
  /** "new": a task that has no date yet. "add": a stretch for a task that is still to be written. */
  kind: "move" | "resize" | "day" | "new" | "add"; pointer: number; x: number; y: number; grab: number; length: number; col: number;
  /** Several days long: it has no place among the hours. */
  long?: boolean; on: boolean; to?: Place };

export function WeekGrid({ first, tasks, filter, openDay, go }: {
  first: string; tasks: TaskRow[]; filter: string; openDay: (day: string, spot: Spot) => void; go: Go;
}) {
  const library = useLibrary(), { today, patch, select } = library, last = move(first, 6), { timeOf } = useTiming();
  const { days: recorded, logs } = useDays(first, last), wide = useWide(1080);
  const [listed, list] = useState(() => recall<boolean>("calendar.list") ?? true), [popup, pop] = useState<Spot>();
  const [drag, setDrag] = useState<Drag>(), [placed, place] = useState<{ id: string; to: Place }>(), [adding, add] = useState<{ day: string; from: number; until: number; spot: Spot }>();
  const scroller = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null), current = useRef<Drag>(undefined), moved = useRef(false), pointer = useRef({ x: 0, y: 0 });
  current.current = drag;

  const weekdays = Array.from({ length: 7 }, (_, i) => move(first, i));
  const loose = useMemo(() => library.open.filter(t => !t.repeatRule && !t.planStart && !t.remindAt && (!filter || t.listId === filter)).sort(compareDeadline), [library.open, filter]);
  const timed = useMemo(() => new Set(weekdays.flatMap(d => plansOn(d, tasks).map(p => p.task.id))), [first, tasks]);
  const top = useMemo(() => weekEvents(tasks.map(t => ({ ...t,
    // What has a time is in the grid below
    ...(timed.has(t.id) ? { planStart: null, planEnd: null } : {}),
    ...(t.dueTime && !t.repeatRule ? { dueDate: null } : {}), remindAt: null,
  })), first), [first, tasks, timed]);
  const lanes = top.reduce((n, e) => Math.max(n, e.lane + 1), 0);

  useLayoutEffect(() => {
    const el = scroller.current!, start = first <= today && today <= last ? Math.max(0, new Date().getHours() - 2) : 8;
    el.scrollTop = Math.min(start, 8) * HOUR;
    // In a narrow window the days do not all fit
    if (first <= today && today <= last) el.scrollLeft = 48 + (days(first, today) + 1) / 7 * (el.scrollWidth - 48) - el.clientWidth;
  }, [first]);
  // Until the change is stored and read again, the task stays where it was dropped
  useEffect(() => place(undefined), [library.all]);

  function placeAt(d: Drag, x: number, y: number): Place {
    const box = body.current!.getBoundingClientRect(), gutter = body.current!.firstElementChild!.getBoundingClientRect().width;
    const col = Math.max(0, Math.min(6, Math.floor((x - box.left - gutter) / ((box.width - gutter) / 7))));
    const below = y > scroller.current!.querySelector(".z-week-head")!.getBoundingClientRect().bottom;
    const s = (y - box.top) / HOUR * 3600;
    if (d.kind === "add") {
      const a = Math.floor(d.grab / QUARTER) * QUARTER, b = Math.max(0, Math.min(DAY, snap(s)));
      return { day: d.col, from: Math.min(a, b), until: Math.max(a + QUARTER, b) };
    }
    if (d.kind === "resize") {
      const t = tasks.find(t => t.id === d.id)!, from = inDay(t.planFrom!);
      return { day: d.col, from, until: Math.min(DAY, Math.max(from + QUARTER, snap(s))) };
    }
    if (!below || d.long) return { day: col, from: null, until: 0 };
    const from = Math.max(0, Math.min(DAY - d.length, snap(s - d.grab)));
    return { day: col, from, until: from + d.length };
  }
  function begin(e: PointerEvent, d: Pick<Drag, "id" | "kind"> & Partial<Drag>) {
    if (e.button !== 0) return;
    e.stopPropagation();
    moved.current = false;
    setDrag({ pointer: e.pointerId, x: e.clientX, y: e.clientY, grab: 0, length: 3600, col: 0, on: false, ...d });
  }
  function follow(e: PointerEvent) {
    const d = current.current;
    if (!d || e.pointerId !== d.pointer) return;
    if (!(e.buttons & 1)) return setDrag(undefined);
    pointer.current = { x: e.clientX, y: e.clientY };
    if (!d.on) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
      // From here on, moves arrive even outside the page
      scroller.current!.setPointerCapture(e.pointerId);
      moved.current = true;
      pop(undefined);
    }
    setDrag({ ...d, on: true, to: placeAt(d, e.clientX, e.clientY) });
  }
  function finish(e: PointerEvent) {
    const d = current.current;
    if (!d || e.pointerId !== d.pointer) return;
    setDrag(undefined);
    if (!d.on || !d.to) return;
    // The click that ends a drag is not a click on the task
    setTimeout(() => { moved.current = false; });
    if (d.kind === "add") return add({ day: move(first, d.col), from: d.to.from!, until: d.to.until, spot: spotAt(e.clientX, e.clientY) });
    put(d.id, d.to, d.kind === "day" ? d.col : undefined);
  }
  /** Stores a new place. `col`: the day of the week where a longer task was grabbed. */
  function put(id: string, to: Place, col?: number) {
    const t = library.all.find(t => t.id === id), day = move(first, to.day);
    if (!t) return;
    let change: TaskPatch;
    if (to.from !== null) change = { planStart: day, planEnd: day, planFrom: text(to.from), planUntil: text(to.until) };
    else {
      const start = t.planStart && col !== undefined ? move(t.planStart, to.day - col) : day;
      const end = t.planStart && t.planEnd ? move(start, days(t.planStart, t.planEnd)) : start;
      // A deadline without a plan moves as a deadline
      change = !t.planStart && t.dueDate && col !== undefined ? { dueDate: move(t.dueDate, to.day - col) }
        : { planStart: start, planEnd: end, planFrom: "", planUntil: "" };
    }
    if (Object.entries(change).every(([key, value]) => (t[key as keyof TaskRow] ?? "") === value)) return;
    place({ id, to });
    patch(id, change);
  }
  useEffect(() => {
    if (!drag?.on) return;
    // Near the edge the grid moves along
    const timer = setInterval(() => {
      const el = scroller.current!, box = el.getBoundingClientRect(), { x, y } = pointer.current, head = el.querySelector(".z-week-head")!.getBoundingClientRect().bottom;
      const by = y > box.bottom - 28 ? 8 : y > head && y < head + 24 ? -8 : 0, before = el.scrollTop;
      el.scrollTop += by;
      if (el.scrollTop !== before && current.current) setDrag({ ...current.current, to: placeAt(current.current, x, y) });
    }, 16);
    const stop = (e: globalThis.KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDrag(undefined); } };
    window.addEventListener("keydown", stop, true);
    return () => { clearInterval(timer); window.removeEventListener("keydown", stop, true); };
  }, [drag?.on]);
  const pressed = (id: string) => { if (!moved.current) select(id); };
  function nudge(e: KeyboardEvent, t: TaskRow, day: number) {
    const by = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
    if (!by || !e.altKey) return;
    e.preventDefault();
    const from = inDay(t.planFrom!), length = Math.max(QUARTER, t.planUntil ? inDay(t.planUntil) - from : t.estimate ? planLength(t, 0) : HALF);
    const next = Math.max(0, Math.min(DAY - length, from + by[1] * QUARTER));
    if (day + by[0] >= 0 && day + by[0] <= 6) put(t.id, { day: day + by[0], from: next, until: next + length });
  }

  const ghost = drag?.on ? drag.to : placed?.to, ghostId = drag?.on ? drag.id : placed?.id, moving = ghostId ? library.all.find(t => t.id === ghostId) : undefined;
  const draft = drag?.on ? drag.kind === "add" ? drag.to : undefined : adding && { day: days(first, adding.day), from: adding.from, until: adding.until };
  const now = new Date(), nowAt = now.getHours() * 3600 + now.getMinutes() * 60;
  const items = <LooseList tasks={loose} begin={begin} open={pressed} />;
  return <div className={"z-weekbox" + (wide && listed ? " listed" : "")}>
    <div className={"z-week scroll" + (drag?.on ? " dragging" : "")} ref={scroller} onPointerMove={follow} onPointerUp={finish} onPointerCancel={() => setDrag(undefined)}>
      <div className="z-week-head">
        <div className="z-week-days">
          <button type="button" className={"z-loose" + (wide && listed ? " on" : "")} title={tr("没有排日期的任务")}
            onClick={e => { if (wide) { list(!listed); remember("calendar.list", !listed); } else pop(popup ? undefined : spotOf(e.currentTarget)); }}>
            {tr("待排")}{loose.length > 0 && <b>{loose.length}</b>}
          </button>
          {weekdays.map(d => <button type="button" key={d} className={d === today ? "today" : ""} onClick={e => openDay(d, spotOf(e.currentTarget))}>
            <span>{weekday(d)}</span><b>{date(d).getDate()}</b><Mark day={d} />
          </button>)}
        </div>
        <div className="z-allday" style={{ height: Math.max(1, lanes) * 21 + 5 }}>
          <span>{tr("全天")}</span>
          <div>
            {top.map(({ task, kind, col, span, lane, later }) => task.id === ghostId ? null : <button type="button" key={task.id + kind + col} className={"z-event " + kind + (task.completed ? " done" : "") + (later ? " later" : "")}
              style={{ "--ink": inkOf(task, kind), left: col / 7 * 100 + "%", width: span / 7 * 100 + "%", top: 2 + lane * 21 } as CSSProperties}
              title={task.title} onClick={() => pressed(task.id)}
              onPointerDown={e => {
                if (task.completed || task.repeatRule) return;
                const box = e.currentTarget.getBoundingClientRect();
                begin(e, {
                  id: task.id, kind: "day", length: planLength(task, timeOf(task.id)), long: kind === "plan" && !!task.planEnd && task.planEnd !== task.planStart,
                  col: col + Math.min(span - 1, Math.floor(span * (e.clientX - box.left) / box.width)),
                });
              }}>
              <span>{kind !== "plan" && <I name={kindIcon[kind]} size={11} />}{task.title}</span>
            </button>)}
            {ghost && ghost.from === null && moving && <span className="z-event ghost" style={{ "--ink": inkOf(moving, "plan"), left: ghost.day / 7 * 100 + "%", width: 100 / 7 + "%", top: 2 + Math.max(0, lanes - 1) * 21 } as CSSProperties}><span>{moving.title}</span></span>}
          </div>
        </div>
      </div>
      <div className="z-week-body" ref={body} style={{ height: 24 * HOUR, "--hour": HOUR + "px" } as CSSProperties}>
        <div className="z-hours">{Array.from({ length: 23 }, (_, i) => <time key={i} style={{ top: (i + 1) * HOUR }}>{hourText(at(first, String(i + 1).padStart(2, "0") + ":00"))}</time>)}</div>
        {weekdays.map((d, i) => {
          const start = bounds(d)[0], day = recorded[i], shown = day?.record ? blocks(day.record, day.links) : [], { timed: worked, rest } = pieces(d, logs, shown);
          const colorOf = (listId: string) => { const list = library.places.get(listId); return !list ? "var(--rest)" : list.isInbox ? "var(--primary)" : list.color; };
          const box = (from: number, until: number, least = 2) => ({ top: from / 3600 * HOUR, height: Math.max(least, (until - from) / 3600 * HOUR - 1) });
          const second = (e: { clientY: number; currentTarget: Element }) => (e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR * 3600;
          return <div key={d} className={"z-col" + (d === today ? " today" : "") + ([0, 6].includes(date(d).getDay()) ? " weekend" : "")}
            onPointerDown={e => { if (e.target === e.currentTarget && e.pointerType !== "touch") begin(e, { id: "", kind: "add", col: i, grab: second(e) }); }}
            onClick={e => {
              if (e.target !== e.currentTarget || moved.current) return;
              const from = Math.min(DAY - 3600, Math.floor(second(e) / 1800) * 1800);
              add({ day: d, from, until: from + 3600, spot: spotAt(e.clientX, e.clientY) });
            }}>
            <button type="button" className="z-real" title={tr("实际")} aria-label={tr("回看") + " " + pretty(d)} tabIndex={-1}
              onClick={() => { if (!moved.current) go({ page: "review", date: d }); }}>
              {rest.map(({ block: { category, project }, from, until }) => <i key={from} className={project ? "linked" : "loose"}
                title={(project && library.places.get(project)?.name || category?.name || tr("未分类")) + " · " + duration(until - from)}
                style={{ ...box(from - start, until - start), background: project ? colorOf(project) : category?.color || "var(--rest)" }} />)}
              {worked.map(({ log, from, until }) => <i key={log.id + from} title={log.title + "\n" + range(from, until)}
                style={{ ...box(from - start, until - start), background: colorOf(log.listId) }} />)}
            </button>
            {columns(plansOn(d, tasks)).map(({ task, from, until, column, of }) => {
              if (task.id === ghostId) return null;
              const place = box(from - start, until - start, 17), size = until - from < 2400 ? " tiny" : until - from < 4200 ? " short" : "", lines = linesIn(place.height, !size);
              return <button type="button" key={task.id} className={"z-plan" + size + (lines > 1 ? " tall" : "") + (task.completed ? " done" : "")}
              style={{ ...place, "--lines": lines, left: `calc(8px + (100% - 10px) * ${column / of})`, width: `calc((100% - 10px) * ${1 / of} - 1px)`, "--ink": inkOf(task, "plan") } as CSSProperties}
              title={task.title + "\n" + range(from, until)} onClick={() => pressed(task.id)} onKeyDown={e => { if (!task.completed) nudge(e, task, i); }}
              onPointerDown={e => { if (!task.completed) begin(e, { id: task.id, kind: "move", col: i, length: until - from, grab: (e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR * 3600 }); }}>
              <b>{task.title}</b><span>{range(from, until)}</span>
              {!task.completed && <i className="z-grip" onPointerDown={e => begin(e, { id: task.id, kind: "resize", col: i })} />}
            </button>; })}
            {tasks.filter(t => (t.dueTime && t.dueDate === d && !t.repeatRule) || (t.remindAt?.startsWith(d) && !t.completed)).map(t => {
              const due = !!t.dueTime && t.dueDate === d && !t.repeatRule, time = due ? t.dueTime! : t.remindAt!.slice(11, 16);
              return <button type="button" key={"mark" + t.id} className="z-moment" style={{ top: inDay(time) / 3600 * HOUR, "--ink": inkOf(t, due ? "due" : "alert") } as CSSProperties}
                title={`${displayTime(time)} ${tr(due ? "截止" : "提醒")} · ${t.title}`} onClick={() => pressed(t.id)}>
                <I name={due ? "Flag" : "Bell"} size={10} /><span>{t.title}</span>
              </button>;
            })}
            {ghost && ghost.from !== null && ghost.day === i && moving && <div className="z-plan ghost" style={{ ...box(ghost.from, ghost.until, 17), left: 8, right: 2, "--ink": inkOf(moving, "plan") } as CSSProperties}>
              <b>{moving.title}</b><span>{displayTime(text(ghost.from))} – {displayTime(text(ghost.until))}</span>
            </div>}
            {draft && draft.day === i && <div className="z-plan ghost" style={{ ...box(draft.from!, draft.until, 17), left: 8, right: 2, "--ink": "var(--primary)" } as CSSProperties}>
              <b>{displayTime(text(draft.from!))} – {displayTime(text(draft.until))}</b>
            </div>}
            {d === today && <div className="z-now" style={{ top: nowAt / 3600 * HOUR }} aria-hidden />}
          </div>;
        })}
      </div>
    </div>
    {wide && listed && <aside className="z-card z-side" onPointerMove={follow} onPointerUp={finish}><header><h2>{tr("待排")}</h2><small>{tr("拖到时间上")}</small></header>{items}</aside>}
    {popup && <Popover spot={popup} label={tr("待排")} close={() => pop(undefined)} className="z-loosebox"><div onPointerMove={follow} onPointerUp={finish}><b>{tr("待排")} <small>{tr("拖到时间上")}</small></b>{items}</div></Popover>}
    {adding && <QuickAdd day={adding.day} from={text(adding.from)} until={text(adding.until)} spot={adding.spot} listId={filter} close={() => add(undefined)}
      change={(from, until) => add({ ...adding, from: inDay(from), until: inDay(until) })} />}
  </div>;
}

function LooseList({ tasks, begin, open }: { tasks: TaskRow[]; begin: (e: PointerEvent, d: { id: string; kind: "new"; length: number }) => void; open: (id: string) => void }) {
  const { timeOf } = useTiming();
  return <div className="z-options">
    {tasks.slice(0, 100).map(t => <button type="button" key={t.id} className="z-grab" onPointerDown={e => begin(e, { id: t.id, kind: "new", length: planLength(t, timeOf(t.id)) })} onClick={() => open(t.id)}>
      <Dot color={t.listName ? t.listColor : "var(--rest)"} /><span className="clip">{t.title}</span>
      {t.dueDate ? <small className="orange"><I name="Flag" size={11} />{pretty(t.dueDate)}</small> : t.estimate ? <small>{lengthText(t.estimate)}</small> : null}
    </button>)}
    {!tasks.length && <p>{tr("没有要排的任务")}</p>}
  </div>;
}

/** A new task on a day, at a time or not. */
export function QuickAdd({ day, from = "", until = "", spot, listId = "", change, close }: {
  day: string; from?: string; until?: string; spot: Spot; listId?: string;
  /** Another valid time was entered. */
  change?: (from: string, until: string) => void; close: () => void;
}) {
  const library = useLibrary(), [title, type] = useState(""), [list, into] = useState(listId), [busy, wait] = useState(false);
  const [start, setStart] = useState(from), [end, setEnd] = useState(until), length = useRef(from && until ? inDay(until) - inDay(from) : 3600);
  const wrong = !!start && !!end && end <= start;
  function enter(from: string, until: string) {
    // Another start moves the end along
    if (from && until && from !== start) until = text(inDay(from) + length.current);
    else if (from && until > from) length.current = inDay(until) - inDay(from);
    setStart(from);
    setEnd(until);
    if (from && until > from) change?.(from, until);
  }
  async function save() {
    if (!title.trim() || wrong || busy) return;
    wait(true);
    const ok = await library.creator({ today: day === library.today })(title.trim(), list, {
      planStart: day, planEnd: day, ...(start ? { planFrom: start, ...(end ? { planUntil: end } : {}) } : {}),
    });
    wait(false);
    if (ok) close();
  }
  return <Popover spot={spot} label={tr("添加任务")} close={close} className="z-quick">
    <b>{md(day)} <span>{weekday(day)}</span></b>
    <input autoFocus value={title} maxLength={300} placeholder={tr("任务名称")} aria-label={tr("任务名称")} onChange={e => type(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} />
    <div className="z-span">
      <input type="time" aria-label={tr("开始")} value={start} onChange={e => enter(e.target.value, end)} /><span>–</span>
      <input type="time" aria-label={tr("结束")} value={end} disabled={!start} onChange={e => enter(start, e.target.value)} />
      <select aria-label={tr("目标项目")} value={list} onChange={e => into(e.target.value)}>
        {library.lists.map(l => <option key={l.id} value={l.isInbox ? "" : l.id}>{l.name}</option>)}
      </select>
    </div>
    {wrong && <small className="danger" role="alert">{tr("结束时间需要晚于开始时间。")}</small>}
    <div className="z-acts"><button type="button" className="btn small primary" disabled={!title.trim() || wrong || busy} onClick={() => void save()}>{tr("添加")}</button></div>
  </Popover>;
}
