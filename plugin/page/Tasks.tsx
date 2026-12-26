// All tasks, in four views.
import { useMemo, useState, type ReactNode } from "react";
import type { TaskRow as Task } from "../../src/api";
import { Composer } from "../../src/Editor";
import { compareDeadline, date, deadlineDate, iso, md, move, occurs, overdue, scheduled, weekday } from "../../src/lib/dates";
import { tr } from "../../src/locale";
import { Empty, I, type IconName } from "../../src/ui";
import { VirtualList } from "../../src/VirtualList";
import { useLibrary } from "./library";
import { Menu, recall, remember, spotOf, type Spot } from "./parts";
import { FinishedAt, Section, TaskRow } from "./TaskRow";

type View = "open" | "important" | "planned" | "done";
type Order = "default" | "due" | "star";
const views: [View, string][] = [["open", "未完成"], ["important", "重要"], ["planned", "已安排"], ["done", "已完成"]];
const orders: [Order, string][] = [["default", "默认顺序"], ["due", "截止日期"], ["star", "重要优先"]];
/** Finished tasks shown before the user asks for more. */
const MANY = 80;

type Group = { key: string; title: ReactNode; tone?: string; color?: string; rows: Task[] };

/** When a planned task is next up. */
function when(t: Task, today: string): number {
  if (overdue(t)) return 0;
  if (occurs(t, today) || deadlineDate(t) === today) return 1;
  const tomorrow = move(today, 1);
  if (occurs(t, tomorrow) || deadlineDate(t) === tomorrow) return 2;
  const dates = (t.repeatRule ? [deadlineDate(t), t.remindAt] : [t.planEnd || t.planStart, t.dueDate, t.remindAt]).filter((d): d is string => !!d && d > today);
  if (!dates.length) return 5;
  return dates.some(d => d.slice(0, 10) <= move(today, 7)) ? 3 : 4;
}

export function Tasks() {
  const library = useLibrary(), { open, done, lists, today, minute } = library;
  const [view, setView] = useState<View>(() => recall("tasks.view") ?? "open"), [order, sort] = useState<Order>(() => recall("tasks.order") ?? "default");
  const [folded, fold] = useState<string[]>(() => recall("tasks.folded") ?? []), [most, more] = useState(MANY), [menu, show] = useState<Spot>();
  const choose = (next: View) => { setView(next); remember("tasks.view", next); more(MANY); };
  const toggle = (key: string) => {
    const next = folded.includes(key) ? folded.filter(k => k !== key) : [...folded, key];
    fold(next);
    remember("tasks.folded", next);
  };

  const groups = useMemo((): Group[] => {
    const sorted = (rows: Task[]) => order === "due" ? [...rows].sort(compareDeadline)
      : order === "star" ? [...rows].sort((a, b) => b.importance - a.importance) : rows;
    if (view === "important") {
      const rows = sorted(open.filter(t => t.importance === 2));
      return rows.length ? [{ key: "important", title: tr("重要"), rows }] : [];
    }
    if (view === "planned") {
      const buckets = [tr("已逾期"), tr("今天"), tr("明天"), tr("7 天内"), tr("以后"), tr("日期已过，还没完成")].map((title, i): Group =>
        ({ key: "when" + i, title, tone: i === 0 ? "danger" : "", rows: [] }));
      for (const t of open) if (scheduled(t)) buckets[when(t, today)].rows.push(t);
      return buckets.filter(g => g.rows.length).map(g => ({ ...g, rows: order === "default" ? [...g.rows].sort(compareDeadline) : sorted(g.rows) }));
    }
    if (view === "done") {
      const byDay = new Map<string, Task[]>();
      for (const t of done.slice(0, most)) {
        const day = iso(new Date(t.completedAt!)), rows = byDay.get(day);
        if (rows) rows.push(t);
        else byDay.set(day, [t]);
      }
      return [...byDay].map(([day, rows]) => ({
        key: day, rows, title: day === today ? tr("今天") : <>{date(day).getFullYear() === date(today).getFullYear() ? "" : day.slice(0, 4) + " "}{md(day)} <small>{weekday(day)}</small></>,
      }));
    }
    const byList = new Map<string, Task[]>();
    for (const t of open) {
      const rows = byList.get(t.listId);
      if (rows) rows.push(t);
      else byList.set(t.listId, [t]);
    }
    return lists.filter(l => byList.has(l.id)).map(l => ({ key: l.id, title: l.name, color: l.isInbox ? "var(--rest)" : l.color, rows: sorted(byList.get(l.id)!) }));
  }, [view, order, open, done, lists, today, minute, most]);

  const empty: Record<View, [IconName, string, string?]> = {
    open: ["ListTodo", tr("没有未完成的任务")],
    important: ["Star", tr("还没有重要任务"), tr("点击任务右侧的星标，即可在这里找到它。")],
    planned: ["CalendarClock", tr("暂无安排"), tr("设置计划、截止日期或提醒后，任务会显示在这里。")],
    done: ["CircleCheck", tr("暂无已完成任务")],
  };
  const [icon, title, sub] = empty[view];
  return <div className="z-page">
    <header className="z-head">
      <div className="seg" role="group" aria-label={tr("任务")}>
        {views.map(([key, label]) => <button type="button" key={key} className={view === key ? "current" : ""} aria-pressed={view === key}
          onClick={() => choose(key)}>{tr(label)}</button>)}
      </div>
      {view !== "done" && <button type="button" className="btn small" aria-haspopup="menu" onClick={e => show(spotOf(e.currentTarget))}>
        <I name="ArrowUpDown" size={14} />{tr(orders.find(([key]) => key === order)![1])}
      </button>}
      {menu && <Menu spot={menu} end label={tr("排序")} close={() => show(undefined)} items={orders.map(([key, label]) => ({
        text: tr(label), checked: order === key, act: () => { sort(key); remember("tasks.order", key); },
      }))} />}
    </header>
    {view !== "done" && <Composer key={view} lists={library.lists} taskRecognition={library.recognition}
      save={library.creator({ important: view === "important", planned: view === "planned" })} />}
    {groups.map(g => <Section key={g.key} title={g.title} count={g.rows.length} tone={g.tone} color={g.color}
      folded={folded.includes(g.key)} fold={() => toggle(g.key)}>
      <VirtualList items={g.rows} estimatedHeight={48} renderItem={t =>
        <TaskRow key={t.id} task={t} project={view !== "open"} note={view === "done" ? <FinishedAt task={t} time /> : undefined} />} />
    </Section>)}
    {!groups.length && <Empty icon={icon} title={title} sub={sub} />}
    {view === "done" && done.length > most && <button type="button" className="btn z-more" onClick={() => more(most + MANY * 2)}>{tr("显示更早")}</button>}
  </div>;
}
