// A stand-in for Backglance to look at the built plugin in a browser:
//   node plugin/scripts/preview.mjs [port] [--demo] [--demo=en] [--at=15:30] [--at=2026-12-24T15:30]
// Its scripts, its content policy and the sandbox of its pages are taken from Backglance's source,
// which is expected next to this repository. Data lives in a temporary folder.
import { createServer as createHttp } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const demo = /^--demo(?:=(\w+))?$/.exec(process.argv.find(a => a.startsWith("--demo")) ?? "");
// A page about the day looks empty at night: --at sets the clock of everything here
const at = /^--at=(?:(\d{4}-\d\d-\d\d)T)?(\d\d:\d\d)$/.exec(process.argv.find(a => a.startsWith("--at=")) ?? "");
const shift = at ? new Date(`${at[1] ?? new Date().toLocaleDateString("sv")}T${at[2]}`).getTime() - Date.now() : 0;
const setClock = shift ? `{const D=Date,by=${shift};globalThis.Date=class extends D{constructor(...a){a.length?super(...a):super(D.now()+by)}static now(){return D.now()+by}}}\n` : "";
if (shift) (0, eval)(setClock);
const port = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) ?? 8775);
const root = fileURLToPath(new URL("../..", import.meta.url));
const files = join(root, "plugin/dist/package");
// Its repository used to be called Hindsight
const reader = ["Backglance", "Hindsight"].map(name => join(root, "..", name, "src-tauri/src/plugins/file_reader.rs"));
const source = await readFile(reader.find(existsSync) ?? reader[0], "utf8");
const constant = name => {
  const found = new RegExp(`const ${name}: &str = r#"([^]*?)"#;`).exec(source);
  if (!found) throw new Error(`${name} is not in file_reader.rs`);
  return found[1];
};
const served = {
  "_page.js": setClock + constant("PAGE_JS"), "_worker.js": setClock + constant("WORKER_JS"),
  "_launcher.js": constant("LAUNCHER_JS"), "_launcher.html": constant("LAUNCHER_HTML"),
};
const policy = [.../const CSP: &\[&str\] = &\[([^]*?)\];/.exec(source)[1].matchAll(/^\s*"(.*?)",/gm)].map(m => m[1]).join("; ");
const manifest = JSON.parse(await readFile(join(files, "manifest.json"), "utf8"));
const pluginHost = `hindsight-plugin.${manifest.id}.localhost:${port}`;

const vite = await createServer({ root, configFile: false, appType: "custom", logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false } });
const { Host } = await vite.ssrLoadModule("/plugin/test/host.ts");
const db = new Host();
const { seedDemo, categories, apps } = await vite.ssrLoadModule("/plugin/test/demo.ts");
if (demo) await seedDemo(db.open(), demo[1]);
/** What Backglance itself would say about a day: here, what the plugin has recorded. */
function totals(date) {
  if (date > new Date().toLocaleDateString("sv")) throw new Error("that day has not come yet");
  const row = db.peek("SELECT name FROM sqlite_master WHERE name = 'activity'").length && db.peek(`SELECT data FROM activity WHERE date = '${date.replace(/[^\d-]/g, "")}'`)[0];
  if (!row) return [];
  const day = JSON.parse(row.data), sums = new Map();
  for (const [from, until, , category] of day.uses) sums.set(category, (sums.get(category) ?? 0) + until - from);
  return [...sums].filter(([category]) => category >= 0).map(([category, seconds]) => ({ ...day.categories[category], seconds, superCategory: null })).sort((a, b) => b.seconds - a.seconds);
}
let granted = [...manifest.permissions, "storage_mb"];
const log = [];
let island = null, shown = 0;

async function call({ method, params }) {
  const need = permission => { if (!granted.includes(permission)) throw new Error("plugin has no permission: " + permission); };
  switch (method) {
    case "db.query": case "db.execute": need("storage_mb"); return db.call(method, params);
    case "notifications.send":
      need("notifications");
      if (params.sound) need("notifications.sound");
      log.push({ at: new Date().toLocaleTimeString("zh-CN"), ...params });
      return null;
    case "island.show": need("island"); island = params; shown++; return null;
    case "island.hide": need("island"); island = null; return null;
    case "stats.day_by_category": need("stats.read"); need("stats.history"); return totals(params.date);
    case "categories.list": need("categories.read"); return Object.values(categories).map(c => ({ ...c, superCategory: null }));
    case "categories.app.list": need("categories.app.read"); return Object.entries(apps).map(([app, categoryId]) => ({ app, categoryId }));
    case "permissions.list": return granted.filter(p => p !== "storage_mb");
    case "preview.state": return { log, island, shown, granted, all: [...manifest.permissions, "storage_mb"], calls: db.calls.length };
    case "preview.grant": granted = params; return null;
    default: throw new Error("unknown method: " + method);
  }
}

const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json", ".txt": "text/plain", ".png": "image/png" };
const server = createHttp(async (request, response) => {
  const send = (status, type, body, headers = {}) => {
    response.writeHead(status, { "Content-Type": type + (type.startsWith("text/") ? "; charset=utf-8" : ""), "Cache-Control": "no-store", ...headers });
    response.end(body);
  };
  const path = new URL(request.url, "http://x").pathname;
  try {
    if (request.headers.host === pluginHost) {
      const name = normalize(path).replaceAll("\\", "/").replace(`/${manifest.version}/`, "");
      const body = served[name] ?? await readFile(join(files, name)).catch(() => undefined);
      return body === undefined || name.includes("..") ? send(404, "text/plain", "Not found")
        : send(200, types[extname(name)] ?? "application/octet-stream", body, { "Content-Security-Policy": policy });
    }
    if (request.headers.host !== `127.0.0.1:${port}` && request.headers.host !== `localhost:${port}`) return send(403, "text/plain", "Forbidden");
    if (path === "/") {
      const page = await readFile(new URL("preview.html", import.meta.url), "utf8");
      return send(200, "text/html", page.replaceAll("{{plugin}}", `http://${pluginHost}/${manifest.version}`));
    }
    if (path === "/call" && request.method === "POST") {
      let body = "";
      for await (const part of request.setEncoding("utf8")) body += part;
      const reply = await call(JSON.parse(body)).then(result => ({ result: result ?? null }), error => ({ error: String(error.message ?? error) }));
      return send(200, "application/json", JSON.stringify(reply));
    }
    send(404, "text/plain", "Not found");
  } catch (error) { send(500, "text/plain", String(error)); }
});
// Longer than any pause between two calls: a connection closed at that moment loses a reply
server.keepAliveTimeout = 600_000;
server.listen(port, "127.0.0.1", () => console.log(`Preview: http://127.0.0.1:${port}/  (data in ${db.dir})`));

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { db.remove(); process.exit(); });
