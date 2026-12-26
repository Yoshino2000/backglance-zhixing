// What Backglance provides to the page (_page.js) and to the background script (_worker.js).
import type { Call } from "../backend/store";

type Hindsight = { call: Call; on(event: string, callback: (data: unknown) => void): void };
const provided = (globalThis as unknown as { hindsight: Hindsight }).hindsight;

/** Commands run one after another, so a reply that never comes would stop all later ones. */
const PATIENCE = 30_000;
export const hindsight: Hindsight = {
  call: (method, params) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("no reply to " + method)), PATIENCE);
    provided.call(method, params).then(resolve, reject).finally(() => clearTimeout(timer));
  }),
  on: (event, callback) => provided.on(event, callback),
};

/** A window that was in front lately. The background script keeps a few of them in memory, never on
 * disk, so that the user can see which words to look for in a title. */
export type Recent = { title: string; host: string | null; app: string };
type Message = "look" | "recent?" | Recent[];
/** Between the plugin's windows and its background script. "look": the database has changed. They also
 * look every few seconds, so nothing depends on this. */
export function openChannel(onMessage: (message: Message) => void) {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel("zhixing");
    channel.onmessage = event => onMessage(event.data);
  } catch { /* Not available: the regular look is enough */ }
  return { send: (message: Message) => channel?.postMessage(message), close: () => channel?.close() };
}
/** Asks the background script for the windows that were in front lately. */
export function recentWindows(patience = 1000): Promise<Recent[]> {
  return new Promise(resolve => {
    const done = (list: Recent[]) => { clearTimeout(timer); channel.close(); resolve(list); };
    const channel = openChannel(message => { if (Array.isArray(message)) done(message); });
    const timer = setTimeout(() => done([]), patience);
    channel.send("recent?");
  });
}
