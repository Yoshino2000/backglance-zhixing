// Deleted tasks and projects.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import * as api from "../../src/api";
import { GroupTrash } from "../../src/GroupActions";
import { clearNoteDrafts } from "../../src/lib/noteDraft";
import { errorText } from "../../src/lib/recovery";
import { tr } from "../../src/locale";
import { Dot, Empty, I, Modal } from "../../src/ui";
import { VirtualList } from "../../src/VirtualList";
import type { TrashPreview } from "../backend/tasks";
import { useLibrary } from "./library";
import { StillRow } from "./TaskRow";

export function Trash() {
  const library = useLibrary(), { trash, data: { removed } } = library;
  const [emptying, ask] = useState(false);
  return <div className="z-page">
    <header className="z-head">
      <div><h1>{tr("回收站")}</h1></div>
      <button type="button" className="btn" disabled={!trash.length && !removed.length} onClick={() => ask(true)}>
        <I name="Trash2" size={14} />{tr("清空回收站")}
      </button>
    </header>
    {removed.length > 0 && <GroupTrash groups={removed} restore={id => void library.run(() => api.restoreList(id), tr("项目已恢复"))} />}
    {trash.length > 0 && <VirtualList items={trash} estimatedHeight={44} renderItem={t =>
      <StillRow key={t.id} task={t} note={t.listName && <span><Dot color={t.listColor} />{t.listName}</span>}
        action={<button type="button" className="btn small" onClick={() => library.restore(t.id)}>{tr("恢复")}</button>} />} />}
    {!trash.length && !removed.length && <Empty icon="Trash2" title={tr("回收站是空的")} />}
    {emptying && <EmptyTrash close={() => ask(false)} />}
  </div>;
}

function EmptyTrash({ close }: { close: () => void }) {
  const library = useLibrary();
  const [preview, show] = useState<TrashPreview>(), [error, fail] = useState(""), [busy, wait] = useState(false);
  const load = () => invoke<TrashPreview>("trash_preview").then(show, e => fail(errorText(e)));
  useEffect(() => { void load(); }, []);
  async function empty() {
    if (!preview) return;
    wait(true);
    fail("");
    try {
      await library.updates.current;
      await invoke("empty_trash", { token: preview.token });
      clearNoteDrafts({ workspace: library.data.boot.workspaceId, taskIds: preview.taskIds });
      await library.refresh().catch(library.failed);
      close();
      library.notify(tr("回收站已清空，清空前的内容已备份"));
    } catch (e) {
      fail(errorText(e));
      await load();
      wait(false);
    }
  }
  const counts = preview && ([["{n} 项任务", preview.tasks], ["{n} 个项目", preview.projects], ["{n} 次计时", preview.logs]] as const).filter(([, n]) => n > 0);
  return <Modal title={tr("清空回收站？")} close={() => { if (!busy) close(); }}>
    <p>{tr("会先自动备份，再永久删除：")}{counts?.map(([text, n]) => tr(text).replace("{n}", String(n))).join(tr("、"))}</p>
    <p>{tr("要找回时，可以在设置里恢复这份备份。")}</p>
    {error && <small className="danger" role="alert">{tr(error)}</small>}
    <div className="actions">
      <button type="button" className="btn" disabled={busy} onClick={close}>{tr("取消")}</button>
      <button type="button" className="btn destructive" disabled={busy || !preview} onClick={() => void empty()}>{tr(busy ? "处理中…" : "永久删除")}</button>
    </div>
  </Modal>;
}
