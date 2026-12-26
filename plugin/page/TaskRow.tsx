// A task in a list, with its menu.
import { useContext, useState, type ReactNode } from "react";
import type { TaskRow as Task } from "../../src/api";
import { days, deadlineDate, md, move, overdue, pretty, repeatLabel } from "../../src/lib/dates";
import { estimateText, lengthText } from "../../src/lib/length";
import { nextMonday } from "../../src/lib/project";
import { displayTime } from "../../src/lib/regional";
import { changeDeadline } from "../../src/lib/taskSchedule";
import { tr } from "../../src/locale";
import { Check, CompletionPreview, Dot, I, Star, type IconName } from "../../src/ui";
import { useLibrary, type Library } from "./library";
import { DateForm, Menu, spotAt, spotOf, withDate, type MenuItem, type Spot } from "./parts";
import { useCueText } from "./sources";
import { useTiming } from "./timing";

/** Plan, deadline, reminder and repetition. On the page of `day`, dates that say no more than that are left out. */
function Meta({ task: t, day = "", project }: { task: Task; day?: string; project: boolean }) {
  const parts: [IconName | "", string, string?][] = [], cue = useCueText(t.completed ? "" : t.cue);
  if (t.repeatRule) parts.push(["Repeat2", repeatLabel(t)]);
  else if (t.planStart) {
    const several = !!t.planEnd && t.planEnd !== t.planStart, time = several || !t.planFrom ? ""
      : displayTime(t.planFrom) + (t.planUntil ? "–" + displayTime(t.planUntil) : "");
    const date = several ? pretty(t.planStart) + " – " + pretty(t.planEnd!) : t.planStart === day ? "" : pretty(t.planStart);
    if (date || time) parts.push([time && !date ? "Clock3" : "CalendarDays", [date, time].filter(Boolean).join(" ")]);
  }
  if (deadlineDate(t) && !(t.repeatRule && t.dueDate === day && !t.dueTime)) {
    const late = overdue(t);
    parts.push(["Flag", withDate("{date} 截止", [t.dueDate === day && t.dueTime ? "" : pretty(t.dueDate!), displayTime(t.dueTime)].filter(Boolean).join(" ")),
      late ? "danger" : t.dueDate === day ? "orange" : ""]);
  }
  if (t.remindAt && !t.completed) parts.push(["Bell", t.repeatRule || t.remindAt.startsWith(day || " ")
    ? displayTime(t.remindAt.slice(11, 16)) : pretty(t.remindAt)]);
  if (cue) parts.push(["BellRing", cue]);
  if (!parts.length && !(project && t.listName)) return null;
  return <span className="z-meta">
    {project && t.listName && <span><Dot color={t.listColor} /><span className="clip">{t.listName}</span></span>}
    {parts.map(([icon, text, tone]) => <span key={icon} className={tone}>{icon && <I name={icon} size={12} />}{text}</span>)}
  </span>;
}

/** Another day for a task: the usual ones, any other, or none. */
function dates(now: string | null, today: string, save: (day: string) => void, clear: string): MenuItem[] {
  const usual = ([["今天", today], ["明天", move(today, 1)], ["后天", move(today, 2)], ["下周一", nextMonday(today)]] as const).filter(([, day], i, all) => all.findIndex(d => d[1] === day) === i);
  return [
    ...usual.map(([text, day]): MenuItem => ({ text: tr(text), note: md(day), checked: day === now, act: () => save(day) })),
    { text: tr("选日期"), icon: "CalendarSearch", form: close => <DateForm value={now ?? today} save={day => { close(); save(day); }} /> },
    ...(now ? ["line", { text: clear, icon: "X", act: () => save("") }] as const : []),
  ];
}
/** What can be changed without opening the task. */
function moves(t: Task, library: Library): MenuItem[] {
  const { today, patch } = library;
  const plan = (day: string) => patch(t.id, !day ? { planStart: "", planEnd: "", planFrom: "", planUntil: "" } : {
    // A plan of several days keeps its length
    planStart: day, planEnd: t.planStart && t.planEnd ? move(day, days(t.planStart, t.planEnd)) : day, inToday: day === today || (day < today && t.inToday),
  });
  return [
    ...(t.repeatRule ? [] : [
      { text: tr("安排到"), icon: "CalendarDays", items: dates(t.planStart, today, plan, tr("清除排期")) },
      { text: tr("截止日期"), icon: "Flag", items: dates(t.dueDate, today, day => patch(t.id, changeDeadline(t, day)), tr("清除截止日期")) },
    ] as MenuItem[]),
    { text: tr("移到项目"), icon: "FolderInput", items: library.lists.map(l => ({
      text: l.name, color: l.isInbox ? "var(--rest)" : l.color, checked: l.id === t.listId,
      act: () => { if (l.id !== t.listId) library.patchAll([t.id], { listId: l.id }, { listId: t.listId }, tr("已移到「{project}」").replace("{project}", () => l.name)); },
    })) },
  ];
}

/** The time a task has taken, and what it should take: 1 小时 20 分 / 2 小时. */
export function Took({ task: { estimate }, spent }: { task: { estimate?: number | null }; spent: number }) {
  const took = spent >= 60 ? lengthText(Math.round(spent / 60)) : "";
  if (!took && !estimate) return null;
  return <span className="z-spent" title={[took && tr("累计用时"), estimate && tr("预计用时")].filter(Boolean).join(" / ")}>
    {!estimate ? took : took ? took + " / " + lengthText(estimate) : estimateText(estimate)}</span>;
}

export function TaskRow({ task: t, day, project = true, note, action }: {
  task: Task; day?: string; project?: boolean;
  /** Why it is offered, or when it was finished. */
  note?: ReactNode;
  /** Takes the place of the timer and the star. */
  action?: ReactNode;
}) {
  const library = useLibrary(), timing = useTiming();
  const [menu, open] = useState<Spot>();
  const done = useContext(CompletionPreview).get(t.id) ?? t.completed;
  const current = timing.running?.taskId === t.id, going = current && timing.going, spent = timing.timeOf(t.id);
  const start = () => void (current ? timing.toggle() : timing.start(t.id));
  const items: MenuItem[] = [
    { text: tr("打开"), icon: "SquarePen", act: () => library.select(t.id) },
    ...(t.completed ? [] : [
      { text: tr(going ? "暂停计时" : current ? "继续计时" : "开始计时"), icon: going ? "Pause" : "Play", act: start },
      { text: tr(t.inToday ? "移出今天" : "加入今天"), icon: "Sun", act: () => library.patch(t.id, { inToday: !t.inToday }) },
    ] as MenuItem[]),
    { text: tr(t.importance === 2 ? "取消重要" : "标为重要"), icon: "Star", act: () => library.patch(t.id, { importance: t.importance === 2 ? 1 : 2 }) },
    ...(t.completed ? [] : ["line", ...moves(t, library)] as MenuItem[]),
    "line",
    { text: tr("移至回收站"), icon: "Trash2", danger: true, act: () => library.remove(t.id) },
  ];
  return <div className={"z-task" + (done ? " done" : "") + (current ? " current" : "")}
    onContextMenu={e => { e.preventDefault(); open(e.clientX || e.clientY ? spotAt(e.clientX, e.clientY) : spotOf(e.currentTarget)); }}>
    <Check task={t} toggle={() => library.toggle(t)} />
    <button type="button" className="z-task-open" onClick={() => library.select(t.id)} onKeyDown={e => {
      if (e.key !== "Delete" || e.repeat || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey || e.nativeEvent.isComposing) return;
      e.preventDefault();
      library.remove(t.id);
    }}>
      <b>{t.title}</b>
      {note ? <span className="z-meta">
        {project && t.listName && <span><Dot color={t.listColor} /><span className="clip">{t.listName}</span></span>}{note}
      </span> : <Meta task={t} day={day} project={project} />}
    </button>
    {t.progress > 0 && !t.completed && <span className="z-percent" title={tr("完成程度")}>{t.progress}%</span>}
    <Took task={t} spent={spent} />
    {action ?? <>
      {!t.completed && <button type="button" className={"icon z-go" + (current ? " on" : "")} onClick={start}
        title={tr(going ? "暂停计时" : current ? "继续计时" : "开始计时")}
        aria-label={tr(going ? "暂停计时" : current ? "继续计时" : "开始计时") + " " + t.title}>
        <I name={going ? "Pause" : "Play"} size={15} />
      </button>}
      <Star task={t} toggle={() => library.patch(t.id, { importance: t.importance === 2 ? 1 : 2 })} />
    </>}
    {menu && <Menu spot={menu} label={t.title} items={items} close={() => open(undefined)} />}
  </div>;
}

/** A task that can only be looked at: in the trash, or in an archived project. */
export function StillRow({ task: t, note, action }: { task: Task; note?: ReactNode; action?: ReactNode }) {
  return <div className={"z-task still" + (t.completed ? " done" : "")}>
    <I name={t.completed ? "CircleCheck" : "Circle"} size={16} />
    <div className="z-task-open"><b>{t.title}</b>{note && <span className="z-meta">{note}</span>}</div>
    {action}
  </div>;
}

/** Date and time a task was finished, for the lists of finished tasks. */
export function FinishedAt({ task, time }: { task: Task; time?: boolean }) {
  if (!task.completedAt) return null;
  const at = new Date(task.completedAt), clock = displayTime(String(at.getHours()).padStart(2, "0") + ":" + String(at.getMinutes()).padStart(2, "0"));
  const date = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
  return <span>{withDate("{time} 完成", time ? clock : md(date))}</span>;
}

export function Section({ title, count, tone = "", folded, fold, color, aside, children }: {
  title: ReactNode; count?: number; tone?: string; folded?: boolean; fold?: () => void; color?: string; aside?: ReactNode; children: ReactNode;
}) {
  const head = <>
    {fold && <I name={folded ? "ChevronRight" : "ChevronDown"} size={14} />}
    {color && <Dot color={color} />}
    <span className="clip">{title}</span>
    {count !== undefined && <span className="badge">{count}</span>}
  </>;
  return <section className={"z-section " + tone}>
    <header>
      <h2>{fold ? <button type="button" aria-expanded={!folded} onClick={fold}>{head}</button> : head}</h2>
      {aside}
    </header>
    {!folded && children}
  </section>;
}
