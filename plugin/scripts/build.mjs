// Builds the plugin into plugin/dist/package: two classic scripts, because Backglance loads the
// background script with importScripts() and its pages allow no inline script.
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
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
await cp(at("src-tauri/icons/icon.png"), join(out, "icon.png"));
await cp(at("LICENSE"), join(out, "LICENSE"));

// The notices of the desktop app start with its own license, the icons and React. The rest is
// about Rust crates, which the plugin does not contain.
const notices = (await readFile(at("THIRD_PARTY_NOTICES.txt"), "utf8")).replaceAll("\r\n", "\n");
const own = notices.slice(0, notices.indexOf("Third-party software and notices"));
const section = n => {
  const start = notices.indexOf(`[${n}] `), end = notices.indexOf(`\n[${n + 1}] `, start);
  if (start < 0 || end < 0) throw new Error(`THIRD_PARTY_NOTICES.txt: no section [${n}]`);
  return notices.slice(start, end).replace(/[=\s]+$/, "");
};
const text = [own.trim(), section(1), section(2)].join("\n\n" + "-".repeat(72) + "\n\n") + "\n";
if (!text.includes("Lucide") || !text.includes("react-dom")) throw new Error("The licenses of Lucide and React moved");
await writeFile(join(out, "ui/licenses.txt"), text);
