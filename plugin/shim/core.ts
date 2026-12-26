// Stands in for @tauri-apps/api/core: the desktop commands run here, on the plugin's own database.
import { createCommands } from "../backend/commands";
import { errorText } from "../backend/error";
import type { Change } from "../backend/state";
import { Store } from "../backend/store";
import { emit } from "./event";
import { hindsight, openChannel } from "./host";

const store = new Store(hindsight.call);
const channel = openChannel(message => { if (message === "look") refresh(); });
store.onCommit = () => channel.send("look");
store.onRemote = changes => {
  const touched = (test: (change: Change) => boolean) => changes.some(test);
  if (touched(c => c.kind === "log" || c.kind === "link" || (c.kind === "meta" && c.id === "timing"))) emit("timing-changed");
  if (touched(c => c.kind === "calendar" || c.kind === "event")) emit("calendars-changed");
  if (touched(c => c.kind === "job" && !!c.row && "status" in c.row && c.row.status === "failed")) emit("reminder-error");
  if (touched(c => ["list", "task", "step", "today", "job"].includes(c.kind) || c.id === "workspace" || c.id === "prefs"))
    emit("app-refresh", "remote");
};

const refresh = () => { if (!document.hidden) void store.pull().catch(() => {}); };
setInterval(refresh, 4000);
document.addEventListener("visibilitychange", refresh);

const commands = createCommands(store, {
  emit, language: navigator.language,
  notify: async (body, sound) => {
    await hindsight.call("notifications.send", { body, sound }).catch(() =>
      hindsight.call("notifications.send", { body })).catch(() => {});
  },
});

commands.license_notices = async () => {
  const reply = await fetch("licenses.txt");
  if (!reply.ok) throw new Error("licenses.txt: " + reply.status);
  return reply.text();
};

export async function invoke<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const command = commands[name];
  if (!command) throw "插件版不支持此操作。";
  try {
    return await command(args) as T;
  } catch (error) {
    // The interface expects the plain string the desktop backend sends
    throw errorText(error);
  }
}
