// Stands in for @tauri-apps/api/event: events stay inside this page.
type Handler<T> = (event: { payload: T }) => void;
const handlers = new Map<string, Set<Handler<unknown>>>();

export async function listen<T>(name: string, handler: Handler<T>): Promise<() => void> {
  const group = handlers.get(name) ?? new Set();
  handlers.set(name, group.add(handler as Handler<unknown>));
  return () => { group.delete(handler as Handler<unknown>); };
}
export function emit(name: string, payload?: unknown) {
  for (const handler of [...handlers.get(name) ?? []]) handler({ payload });
}
