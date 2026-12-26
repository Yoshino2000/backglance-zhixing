import type { Appearance } from "../../src/api";
import { tr } from "../../src/locale";
import { I } from "../../src/ui";
import { useAppearance } from "./theme";

/** The library could not be read, most often because the plugin may not store data. */
export function OpenError({ error, appearance, retry }: { error: string; appearance?: Appearance; retry: () => void }) {
  useAppearance(appearance);
  return <main className="loading z-error">
    <div className="empty-icon"><I name="TriangleAlert" size={20} /></div>
    <h2>{tr("无法打开知行")}</h2>
    <p role="alert">{tr(error)}</p>
    <button type="button" className="btn primary" onClick={retry}>{tr("重试")}</button>
  </main>;
}
