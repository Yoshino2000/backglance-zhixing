// The timer and the time records in the details of a task.
import { useEffect, useState } from "react";
import type { TaskDetail } from "../../src/api";
import { lengthText } from "../../src/lib/length";
import { tr } from "../../src/locale";
import { I } from "../../src/ui";
import type { LogRow } from "../backend/state";
import { seconds } from "../backend/timing";
import { useLibrary } from "./library";
import { clock, dateOf, duration } from "./parts";
import { LogList, RecordDialog } from "./Records";
import { useTiming } from "./timing";

export function TaskTimer({ task }: { task: TaskDetail }) {
  const { running, going, spent, start, toggle } = useTiming();
  if (task.completed) return null;
  const current = running?.taskId === task.id;
  return <button type="button" className="link z-lead" onClick={() => void (current ? toggle() : start(task.id))}>
    <I name={current && going ? "Pause" : "Play"} size={15} />
    {current ? <>{tr(going ? "计时中" : "已暂停")} <time>{clock(spent)}</time></> : tr("开始计时")}
  </button>;
}

export function TaskTime({ task }: { task: TaskDetail }) {
  const { version, timeOf, send } = useTiming(), library = useLibrary();
  const [logs, set] = useState<LogRow[]>([]), [adding, add] = useState(false);
  useEffect(() => {
    let live = true;
    void send<LogRow[]>("task_logs", { taskId: task.id }).then(rows => { if (live && rows) set(rows); });
    return () => { live = false; };
  }, [task.id, version]);
  const total = timeOf(task.id), now = seconds();
  return <div className="editblock">
    <div className="between">
      <div className="flex"><b>{tr("用时")}</b>{total >= 60 && <small>{duration(total)}{task.estimate && " / " + tr("预计 {time}").replace("{time}", lengthText(task.estimate))}</small>}</div>
      <button type="button" className="link" onClick={() => add(true)}><I name="Plus" size={14} />{tr("补记时间")}</button>
    </div>
    {logs.length > 0 ? <LogList logs={logs} /> : <small className="stephelp">{tr("开始计时，或补记一段时间后，会列在这里。")}</small>}
    {adding && <RecordDialog taskId={task.id} close={() => add(false)}
      ask={{ date: dateOf(now) === library.today ? library.today : dateOf(now), span: [now - 1800, now] }} />}
  </div>;
}
