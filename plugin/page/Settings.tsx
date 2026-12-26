import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useState } from "react";
import * as api from "../../src/api";
import type { BackupInfo, RestorePreview } from "../../src/api";
import { readPreference, setPreference } from "../../src/feedback";
import { errorText } from "../../src/lib/recovery";
import { setLocale, tr } from "../../src/locale";
import { BackupRow, RestoreDialog } from "../../src/Recovery";
import { RegionalSettings } from "../../src/RegionalSettings";
import { I, Modal } from "../../src/ui";
import type { Settings as Values } from "../backend/commands";
import { version } from "../manifest.json";
import { BackupTools, ImportBackup } from "./Backups";
import { usePermissions } from "./days";
import { useLibrary } from "./library";
import { Card, Setting, Switch } from "./parts";
import { useTiming } from "./timing";

const CalendarManager = lazy(async () => ({ default: (await import("../../src/CalendarManager")).CalendarManager }));

export function Settings({ enter }: { enter: (workspace: string) => void }) {
  const library = useLibrary(), { data: { appearance }, run } = library, allowed = usePermissions();
  const [values, set] = useState<Values>(), [sound, chime] = useState(() => readPreference("completionSound"));
  const [calendars, manage] = useState(false), [clearing, clear] = useState(false), [notices, read] = useState<string>();
  const load = () => invoke<Values>("settings").then(set, library.failed);
  useEffect(() => { void load(); }, []);
  async function change(part: Partial<Values>) {
    set(old => old && { ...old, ...part });
    await invoke("change_settings", { change: part }).catch(library.failed);
    await load();
  }
  const can = (...names: string[]) => !allowed || names.every(name => allowed.includes(name));
  const refused = tr("没有允许知行使用这项权限，可以在 Backglance 的插件设置里更改。");
  const leaving = can("focus.changed"), island = can("island"), seen = can("focus.changed", "focus.app");
  return <div className="z-page z-settings">
    <header className="z-head"><div><h1>{tr("设置")}</h1></div></header>
    <Card title={tr("外观与语言")}>
      <Setting title={tr("外观")} help={tr("Backglance 不会把自己的外观告诉插件。两边不一样时在这里改。")}>{id => <select id={id} value={appearance.mode}
        onChange={e => void run(() => api.setAppearance(appearance.theme, e.target.value))}>
        <option value="system">{tr("跟随系统")}</option><option value="light">{tr("浅色")}</option><option value="dark">{tr("深色")}</option>
      </select>}</Setting>
      <Setting title={tr("语言")}>{id => <select id={id} value={appearance.language || "system"} onChange={e => {
        const language = e.target.value;
        void run(async () => { await api.setLanguage(language); setLocale(language); });
      }}><option value="system">{tr("跟随系统")}</option><option value="zh">简体中文</option><option value="en">English</option><option value="ja">日本語</option></select>}</Setting>
    </Card>
    <Card title={tr("任务与提醒")}>
      <Switch title={tr("识别任务里的日期")} help={tr("「明天下午 3 点交报告」会变成一个带日期的任务。")} value={library.recognition} change={library.setRecognition} />
      <Switch title={tr("完成任务时播放提示音")} value={sound} change={on => { setPreference("completionSound", on); chime(on); }} />
      <Switch title={tr("通知和岛上不显示任务名称")} value={appearance.hideNotificationTitles} change={hide => void run(() => api.setHideNotificationTitles(hide))} />
      {!can("notifications") && <p>{tr("没有允许知行发送通知，到时间的提醒只会出现在右上角。可以在 Backglance 的插件设置里更改。")}</p>}
    </Card>
    {values && <Card title={tr("计时与活动记录")}>
      <Switch title={tr("离开电脑时暂停计时")} help={leaving ? tr("30 分钟内回来会自动继续。") : refused} value={values.pauseAway && leaving} disabled={!leaving} change={pauseAway => void change({ pauseAway })} />
      <Switch title={tr("在岛上显示计时和提醒")} help={island ? undefined : refused} value={values.island && island} disabled={!island} change={island => void change({ island })} />
      <Switch title={tr("计划开始时在岛上提示")} help={tr("任务计划了几点开始，到时候会在岛上显示 3 分钟，可以直接开始计时。不发通知。")}
        value={values.plans && values.island && island} disabled={!island || !values.island} change={plans => void change({ plans })} />
      <Switch title={tr("记录使用应用的时间段")} value={values.record && seen} disabled={!seen} change={record => void change({ record })}
        help={seen ? tr("用来画时间轴和计算项目用时。只记应用名和分类。窗口标题和网站只用来对照你给项目设的关联，不会保存。数据只存在本机，保留两年。") : refused} />
      <Setting title={tr("已有的活动记录")} help={tr("任务的计时不受影响。")}>{id => <button type="button" id={id} className="btn small" onClick={() => clear(true)}>{tr("清除…")}</button>}</Setting>
    </Card>}
    <div className="z-card"><RegionalSettings />
      <Setting title={tr("我的日历")} help={tr("纪念日、课表、排班，可以从 ICS 或 Excel 导入。")}>{id => <button type="button" id={id} className="btn small" onClick={() => manage(true)}>{tr("日历管理")}</button>}</Setting>
    </div>
    <Backups enter={enter} />
    <Card title={tr("关于")}>
      <p>{tr("知行插件版")} {version}<br />{tr("由知行改编")} · © 2026 杨天羿 (YANG TIANYI) · MIT</p>
      <div><button type="button" className="link" onClick={() => void api.licenseNotices().then(read, library.failed)}>{tr("开源许可")}</button></div>
    </Card>
    {calendars && <Suspense fallback={null}><CalendarManager initial={{ screen: "list" }} day={library.today} close={() => manage(false)} /></Suspense>}
    {clearing && <Modal title={tr("清除活动记录？")} close={() => clear(false)}>
      <p>{tr("会永久删除知行保存的应用使用时间段。Backglance 自己的记录、任务和计时都不受影响。")}</p>
      <div className="actions">
        <button type="button" className="btn" onClick={() => clear(false)}>{tr("取消")}</button>
        <button type="button" className="btn destructive" onClick={() => { clear(false); void run(() => invoke("clear_activity"), tr("活动记录已清除")); }}>{tr("清除")}</button>
      </div>
    </Modal>}
    {notices !== undefined && <Modal title={tr("开源许可")} className="z-notices" close={() => read(undefined)}><pre>{notices}</pre></Modal>}
  </div>;
}

function Backups({ enter }: { enter: (workspace: string) => void }) {
  const library = useLibrary(), { running } = useTiming(), [list, set] = useState<BackupInfo[]>(), [busy, wait] = useState(false), [error, fail] = useState("");
  const [chosen, choose] = useState<BackupInfo>(), [all, show] = useState(false);
  const load = () => api.listBackups().then(set, e => fail(errorText(e)));
  useEffect(() => { void load(); }, []);
  const rows = all ? list : list?.slice(0, 4);
  return <Card title={tr("备份与恢复")} className="z-backups">
    <p>{tr("每天自动备份任务、项目、计时和日历，保留最近的几份。活动记录不进备份。卸载插件并删除数据时，备份也会删除，请先导出。")}</p>
    <div className="z-acts">
      <button type="button" className="btn" disabled={busy} onClick={() => {
        wait(true);
        fail("");
        void api.createBackup().then(load, e => fail(errorText(e))).finally(() => wait(false));
      }}><I name="Database" size={14} />{tr("立即备份")}</button>
      <ImportBackup disabled={busy} report={fail} done={added => { void load(); choose(added); }} />
    </div>
    {error && <small className="danger" role="alert">{tr(error)}</small>}
    {rows?.map(b => <BackupRow key={b.path} source={b} disabled={busy} select={() => choose(b)}><BackupTools source={b} removed={() => void load()} /></BackupRow>)}
    {list && list.length > 4 && <button type="button" className="link" onClick={() => show(!all)}>{all ? tr("收起") : tr("显示全部 {n} 份").replace("{n}", String(list.length))}</button>}
    {chosen && <RestoreDialog source={chosen} blocked={!!running} close={() => choose(undefined)}
      restore={(preview: RestorePreview) => library.session.restore(preview, library.updates.current, enter, library.refreshSafe)} />}
  </Card>;
}
