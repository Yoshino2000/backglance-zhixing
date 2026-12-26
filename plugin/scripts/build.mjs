// Builds the plugin into plugin/dist/package: two classic scripts, because Backglance loads the
// background script with importScripts() and its pages allow no inline script.
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const at = (...parts) => join(root, ...parts);
const out = at("plugin/dist/package");
await rm(out, { recursive: true, force: true });
await mkdir(join(out, "ui"), { recursive: true });

function bundle(entry, dir, name) {
  return build({
    root, configFile: false, mode: "backglance", publicDir: false, logLevel: "warn", plugins: [react()],
    define: { "process.env.NODE_ENV": '"production"' },
    resolve: { alias: {
      "@tauri-apps/api/core": at("plugin/shim/core.ts"),
      "@tauri-apps/api/event": at("plugin/shim/event.ts"),
    } },
    build: {
      outDir: dir, emptyOutDir: false, assetsInlineLimit: 1e6, target: ["chrome120", "safari17"],
      lib: { entry: at(entry), formats: ["iife"], name: "zhixing", fileName: () => name + ".js", cssFileName: name },
    },
  });
}
await bundle("plugin/page/main.tsx", join(out, "ui"), "app");
await bundle("plugin/background.ts", out, "background");

await cp(at("plugin/page/index.html"), join(out, "ui/index.html"));
await cp(at("plugin/manifest.json"), join(out, "manifest.json"));
await cp(at("plugin/icon.png"), join(out, "icon.png"));
await cp(at("LICENSE"), join(out, "LICENSE"));
await cp(at("THIRD_PARTY_NOTICES.txt"), join(out, "ui/licenses.txt"));
