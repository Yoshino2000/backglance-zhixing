// Reminders that have fired or were missed, until the user deals with them.
import * as api from "../../src/api";
import { pretty } from "../../src/lib/dates";
import { localTime } from "../../src/lib/dates";
import { tr } from "../../src/locale";
import { I, IconBtn } from "../../src/ui";
import { useLibrary } from "./library";
import { Popover, type Spot } from "./parts";

const states: Record<string, string> = { missed: "未按时送达", failed: "发送失败" };

export function Reminders({ spot, close }: { spot: Spot; close: () => void }) {
  const library = useLibrary(), { jobs } = library.data;
  return <Popover spot={spot} end label={tr("提醒")} close={close} className="z-alerts">
    <b>{tr("提醒")}</b>
    {jobs.map(job => <div className="z-alert" key={job.id}>
      <button type="button" className="z-alert-open" onClick={() => { close(); library.select(job.taskId); }}>
        <span className="clip">{job.title}</span>
        <small className={states[job.status] ? "orange" : ""}>
          {pretty(localTime(new Date(job.fireAt)))}{states[job.status] && " · " + tr(states[job.status])}
        </small>
      </button>
      <button type="button" className="btn small" onClick={() => void library.run(() => api.snoozeAlert(job.id), tr("10 分钟后再次提醒"))}>{tr("稍后")}</button>
      <button type="button" className="btn small" onClick={() => library.complete(job.taskId, true)}><I name="Check" size={13} />{tr("完成")}</button>
      <IconBtn name="X" size={14} label={tr("知道了")} onClick={() => void library.run(() => api.dismissAlert(job.id))} />
    </div>)}
    {!jobs.length && <p>{tr("没有待处理的提醒")}</p>}
  </Popover>;
}
