// One day from top to bottom: what was planned beside what was done.
import { useMemo } from "react";
import type { TaskRow } from "../../src/api";
import { hour12 } from "../../src/lib/regional";
import { tr } from "../../src/locale";
import { I } from "../../src/ui";
import { blocks, bounds, type Block } from "../backend/activity";
import type { Span } from "../backend/state";
import { seconds, type LogItem } from "../backend/timing";
import { RUNNING, type Day } from "./days";
import { useLibrary } from "./library";
import { duration, range, spotOf, wall, type Spot } from "./parts";
import { columns, hoursFor, pieces, plansOn } from "./plans";

export type Pick = { from: number; until: number; spot: Spot } & ({ log: LogItem } | { block: Block } | { plan: TaskRow });

export const hourText = (at: number) => {
  const time = wall(at), hour = Number(time.slice(0, 2));
  return hour12() ? `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}` : time;
};

/** How many lines of its title a block has room for, above a line with the time if it has one. */
export const linesIn = (height: number, time = true) => Math.max(1, Math.floor((height - (time ? 18 : 4)) / 15));

export function Timeline({ day, logs, tasks, hour, compact = false, pick }: {
  day: Day; logs: readonly LogItem[]; tasks: readonly TaskRow[];
  /** Height of an hour. */
  hour: number; compact?: boolean; pick: (what: Pick) => void;
}) {
  const library = useLibrary(), { date, record, links } = day, [start, end] = bounds(date);
  const now = seconds(), today = now >= start && now < end;
  const shown = useMemo(() => record ? blocks(record, links) : [], [record, links]);
  const plans = useMemo(() => columns(plansOn(date, tasks)), [date, tasks]);
  const { timed, rest } = pieces(date, logs, shown);
  const spans: Span[] = [...plans.map((p): Span => [p.from, p.until]), ...timed.map((t): Span => [t.from, t.until]),
    ...shown.map((b): Span => [b.from, b.until]), ...(today ? [[now, now + 60] as Span] : [])];
  const [first, last] = hoursFor(date, spans, compact ? [9, 17] : [9, 18]);
  const top = (at: number) => (at - start - first * 3600) / 3600 * hour;
  const box = (from: number, until: number, least = 3) => {
    const a = top(Math.max(from, start + first * 3600));
    const height = Math.max(least, top(Math.min(until, start + last * 3600)) - a - 1);
    return { top: a, height, "--row": Math.min(18, height) + "px", "--lines": linesIn(height) };
  };
  const lines = (height: number) => (height < 11 ? " tiny" : height < 32 ? " short" : linesIn(height) > 1 ? " tall" : "");
  const colorOf = (listId: string) => {
    const list = library.places.get(listId);
    return !list || list.isInbox ? "var(--primary)" : list.color;
  };

  return <div className={"z-timeline" + (compact ? " compact" : "")}>
    <div className="z-lanes" aria-hidden><span /><span>{tr("计划")}</span><span>{tr("实际")}</span></div>
    <div className="z-axis" style={{ height: (last - first) * hour, "--hour": hour + "px" } as React.CSSProperties}>
      {Array.from({ length: last - first }, (_, i) =>
        <time key={i} style={{ top: i * hour }}>{hourText(start + (first + i) * 3600)}</time>)}
      <div className="z-lane plan">
        {plans.map(({ task, from, until, column, of }) => {
          const place = box(from, until, 15);
          return <button type="button" key={task.id} className={"z-plan" + lines(place.height) + (task.completed ? " done" : "")}
            title={`${task.title}\n${range(from, until)}`}
            style={{ ...place, left: column / of * 100 + "%", width: `calc(${100 / of}% - 2px)`, "--ink": colorOf(task.listId) } as React.CSSProperties}
            onClick={e => pick({ plan: task, from, until, spot: spotOf(e.currentTarget) })}>
            <b>{task.completed && <I name="Check" size={11} />}{task.title}</b><span>{range(from, until)}</span>
          </button>;
        })}
      </div>
      <div className="z-lane real">
        {shown.map(b => <i key={b.from} className="z-strip" style={{ ...box(b.from, b.until, 2), background: b.category?.color || "var(--rest)" }} />)}
        {rest.map(({ block, from, until }) => {
          const place = box(from, until), name = block.category?.name ?? tr("未分类"), apps = block.apps.slice(0, 3).map(a => a.name).join(", ");
          const linked = block.project;
          return <button type="button" key={from} className={"z-act" + lines(place.height) + (linked ? " linked" : "")}
            style={{ ...place, "--ink": linked && colorOf(linked) } as React.CSSProperties}
            title={`${name}\n${range(from, until)}\n${apps}`} onClick={e => pick({ block, from, until, spot: spotOf(e.currentTarget) })}>
            <b>{name}</b><span>{apps}</span>
          </button>;
        })}
        {timed.map(({ log, from, until }) => {
          const place = box(from, until);
          return <button type="button" key={log.id + from} className={"z-log" + lines(place.height) + (log.id === RUNNING ? " live" : "")}
            style={{ ...place, "--ink": colorOf(log.listId) } as React.CSSProperties}
            title={`${log.title}\n${range(from, until)} · ${duration(until - from)}`}
            onClick={e => pick({ log, from, until, spot: spotOf(e.currentTarget) })}>
            <b>{log.title}</b><span>{range(from, until)}</span>
          </button>;
        })}
      </div>
      {today && <div className="z-now" style={{ top: top(now) }} aria-hidden />}
    </div>
  </div>;
}
