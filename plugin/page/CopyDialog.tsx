import { useRef, useState } from "react";
import { tr } from "../../src/locale";
import { I, Modal } from "../../src/ui";

/** Without `file` and `hint` the text is a table to paste into a spreadsheet. */
export type CopyText = { text: string; file?: string; hint?: string };

/** Cells to paste into a spreadsheet. As in exportCsv, a name must not turn into a formula there. */
export const tableText = (rows: string[][]) => rows.map(row =>
  row.map(cell => (/^'*\s*[=+\-@＝＋－＠]/u.test(cell) ? "'" : "") + cell).join("\t")).join("\r\n");

/** Plugin pages have no access to the clipboard API or to downloads. The copy command works. */
function copyText(text: string): boolean {
  let copied = false;
  const fill = (event: ClipboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    event.clipboardData?.setData("text/plain", text);
    copied = !!event.clipboardData;
  };
  document.addEventListener("copy", fill, true);
  try { return document.execCommand("copy") && copied; }
  finally { document.removeEventListener("copy", fill, true); }
}

export function CopyDialog({ content: { text, file, hint }, close }: { content: CopyText; close: () => void }) {
  const [copied, report] = useState<boolean>();
  const area = useRef<HTMLTextAreaElement>(null);
  const [before, after] = tr("复制后粘贴到记事本，保存为「{name}」。").split("{name}");
  return <Modal title={tr(hint ? "复制为文字" : "导出")} className="copy-dialog" close={close}>
    <p>{file ? <>{before}<b>{file}</b>{after}</> : hint ?? tr("复制后直接粘贴到 Excel 表格中。")}</p>
    <textarea ref={area} readOnly rows={7} aria-label={tr("内容预览")}
      value={text.length > 3000 ? text.slice(0, 3000) + "…" : text} />
    <div className="actions">
      <small role="status" className={copied === false ? "danger" : ""}>
        {copied === undefined ? "" : tr(copied ? "已复制全部内容。" : "复制失败，请重试。")}
      </small>
      <button type="button" className="btn" onClick={close}>{tr("关闭")}</button>
      <button type="button" className="btn primary" onClick={() => {
        area.current?.select();
        report(copyText(text));
      }}><I name={copied ? "Check" : "Copy"} size={16} />{tr("复制全部内容")}</button>
    </div>
  </Modal>;
}
