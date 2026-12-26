import { useEffect } from "react";
import type { Appearance } from "../../src/api";
import { normalizeMode, resolveMode } from "../../src/theme";

/** Backglance does not tell plugins which theme it shows. "system" follows Windows or macOS, as Backglance does by default. */
export function applyMode(mode: string | undefined) {
  document.documentElement.dataset.mode = resolveMode(normalizeMode(mode));
}
export function useAppearance(appearance: Appearance | undefined) {
  const mode = appearance?.mode;
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)"), apply = () => applyMode(mode);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [mode]);
}
