// What the plugin adds to a task: how long it should take, and another occasion to be reminded of it.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { lengthText } from "../../src/lib/length";
import { tr } from "../../src/locale";
import type { ExtraProps } from "../../src/TaskScheduleFields";
import { Dot, I, type IconName } from "../../src/ui";
import { usePermissions } from "./days";
import { useCueText, useSources } from "./sources";

const usual = [15, 30, 60, 120, 240];

export function Extras({ task, change, repeating }: ExtraProps) {
  return <>
    <Estimate minutes={task.estimate || 0} change={estimate => change({ estimate })} />
    {!repeating && <Cue cue={task.cue || ""} change={cue => change({ cue })} />}
  </>;
}

/** A line that opens, like the reminder above it. */
function Row({ icon, label, value, children }: { icon: IconName; label: string; value: string; children: (close: () => void) => ReactNode }) {
  const [open, expand] = useState(false), row = useRef<HTMLDivElement>(null);
  // It may open below the edge of the dialog
  useEffect(() => { if (open) row.current!.scrollIntoView({ block: "nearest" }); }, [open]);
  return <div className="editrow" ref={row}>
    <button type="button" className="option" aria-expanded={open} onClick={() => expand(!open)}>
      <I name={icon} />{label}
      <span className={value ? "" : "muted"}>{value || tr("添加…")}</span>
      <I name={open ? "ChevronUp" : "ChevronDown"} size={16} />
    </button>
    {open && children(() => expand(false))}
  </div>;
}

function Estimate({ minutes, change }: { minutes: number; change: (minutes: number) => void }) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  // Saved on Enter or when the field is left, like a date
  const part = (label: string, value: number, most: number, save: (n: number) => void) => <label>
    <input type="number" min={0} max={most} key={value} defaultValue={value} aria-label={tr("预计用时") + " " + label}
      onFocus={e => e.currentTarget.select()} onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
      onBlur={e => {
        const box = e.currentTarget, n = box.valueAsNumber;
        if (box.validity.valid && Number.isInteger(n) && n !== value) save(n);
        else box.value = String(value);
      }} />{label}</label>;
  return <Row icon="Hourglass" label={tr("预计用时")} value={minutes ? lengthText(minutes) : ""}>{close => <div className="edittools z-estimate">
    <div className="flex" role="group" aria-label={tr("预计用时")}>{usual.map(m =>
      <button type="button" key={m} className="pill" aria-pressed={m === minutes} onClick={() => { change(m); close(); }}>{lengthText(m)}</button>)}</div>
    <div className="between">
      <div className="flex">{part(tr("小时"), hours, 999, h => change(h * 60 + rest))}{part(tr("分钟"), rest, 59, m => change(hours * 60 + m))}</div>
      {minutes > 0 && <button type="button" className="subtle" onClick={() => { change(0); close(); }}>{tr("清除")}</button>}
    </div>
    <small>{tr("写任务名时也可以直接写在最后，比如「写报告 2 小时」。")}</small>
  </div>}</Row>;
}

function Cue({ cue, change }: { cue: string; change: (cue: string) => void }) {
  return <Row icon="BellRing" label={tr("合适的时候提醒")} value={useCueText(cue)}>{close =>
    <CueTools cue={cue} pick={next => { change(next); close(); }} />}</Row>;
}
function CueTools({ cue, pick }: { cue: string; pick: (cue: string) => void }) {
  const [text, type] = useState(""), allowed = usePermissions(), sources = useSources();
  if (allowed && !(allowed.includes("focus.changed") && allowed.includes("focus.app")))
    return <div className="edittools"><small>{tr("没有允许知行读取正在使用的应用，所以不知道什么时候合适。可以在 Backglance 的插件设置里更改。")}</small></div>;
  const words = text.trim().toLocaleLowerCase(), found = (sources ?? []).filter(s => !words || s.name.toLocaleLowerCase().includes(words));
  // An app says more about the moment than a category
  const list = [...found.filter(s => s.key.startsWith("app:")), ...found.filter(s => !s.key.startsWith("app:"))].slice(0, 60);
  return <div className="edittools z-cue">
    <div className="between">
      <button type="button" className="pill" aria-pressed={cue === "back"} onClick={() => pick("back")}>{tr("回到电脑时")}</button>
      {cue && <button type="button" className="subtle" onClick={() => pick("")}>{tr("清除")}</button>}
    </div>
    <label className="z-find"><I name="Search" size={14} /><input value={text} maxLength={200} onChange={e => type(e.target.value)}
      aria-label={tr("用到这个应用或分类时")} placeholder={tr("用到这个应用或分类时")} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} /></label>
    <div className="z-options">
      {list.map(s => <button type="button" key={s.key} onClick={() => pick(s.key)}>
        <Dot color={s.color ?? "var(--rest)"} /><span className="clip">{s.name}</span>{s.key === cue ? <I name="Check" size={14} /> : <small>{s.note}</small>}
      </button>)}
      {!list.length && <p>{tr("没有匹配的应用或分类")}</p>}
    </div>
    <small>{tr("只提醒一次。切换窗口时路过不算，停下来用才算。")}</small>
  </div>;
}
