import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import type { BackupInfo } from "../../src/api";
import { localTime } from "../../src/lib/dates";
import { errorText } from "../../src/lib/recovery";
import { tr } from "../../src/locale";
import { I, IconBtn, Modal } from "../../src/ui";
import { CopyDialog, type CopyText } from "./CopyDialog";

/** Export and delete, on each backup in the settings. */
export function BackupTools({ source, removed }: { source: BackupInfo; removed: () => void }) {
  const [content, show] = useState<CopyText>();
  const [removing, ask] = useState(false);
  const [error, fail] = useState("");
  async function run(action: () => Promise<void>) {
    fail("");
    try { await action(); } catch (e) { fail(errorText(e)); }
  }
  const date = localTime(new Date(source.createdAt)).slice(0, 10);
  return <div className="backup-tools">
    <IconBtn name="Download" label={tr("导出备份")} onClick={() => void run(async () => {
      show({ text: await invoke<string>("export_data", { path: source.path }), file: `zhixing-${date}.json` });
    })} />
    <IconBtn name="Trash2" label={tr("删除备份")} onClick={() => ask(true)} />
    {error && <small role="alert" className="danger">{tr(error)}</small>}
    {content && <CopyDialog content={content} close={() => show(undefined)} />}
    {removing && <Modal title={tr("删除这份备份？")} close={() => ask(false)}>
      <p>{tr("当前资料库不受影响。删除后无法找回这份备份。")}</p>
      <div className="actions">
        <button className="btn" onClick={() => ask(false)}>{tr("取消")}</button>
        <button className="btn destructive" onClick={() => {
          ask(false);
          void run(async () => { await invoke("delete_backup", { path: source.path }); removed(); });
        }}>{tr("确认删除")}</button>
      </div>
    </Modal>}
  </div>;
}

export function ImportBackup({ disabled, done, report }: {
  disabled: boolean; done: (added: BackupInfo) => void; report: (error: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [reading, wait] = useState(false);
  async function open(file: File | undefined) {
    if (!file) return;
    wait(true);
    report("");
    try {
      if (file.size > 100 * 1024 * 1024) throw new Error("这不是知行插件导出的数据，或文件已损坏。");
      done(await invoke<BackupInfo>("import_data", { text: await file.text() }));
    } catch (e) { report(tr(errorText(e))); }
    finally { wait(false); }
  }
  return <>
    <input type="file" hidden ref={input} accept=".json,.txt,application/json" aria-label={tr("导入备份")}
      onChange={e => { void open(e.target.files?.[0]); e.target.value = ""; }} />
    <button className="btn import-backup" disabled={disabled || reading} onClick={() => input.current?.click()}>
      <I name="FolderInput" size={16} />{tr(reading ? "处理中…" : "导入备份")}
    </button>
  </>;
}
