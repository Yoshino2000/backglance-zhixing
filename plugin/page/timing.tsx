// The running timer and the time each task has taken, for all pages.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { lengthText } from "../../src/lib/length";
import { tr } from "../../src/locale";
import { IconBtn } from "../../src/ui";
import type { TimingState } from "../backend/commands";
import type { LogRow } from "../backend/state";
import { elapsed } from "../backend/timing";
import { useLibrary, type Library } from "./library";
import { clock, duration, Menu, OpenButton, Swatch, timeOf, type MenuItem, type Spot } from "./parts";

/** Without a sign of the background script for this long, the page looks after the timer. */
const QUIET = 45_000;

export type Timing = ReturnType<typeof useTimingState>;
const TimingContext = createContext<Timing | null>(null);
export const TimingProvider = TimingContext.Provider;
export const useTiming = () => useContext(TimingContext)!;

export function useTimingState(library: Library) {
  const [state, set] = useState<TimingState>({ running: null, times: {}, beat: 0 });
  const [now, tick] = useState(Date.now);
  /** Counts changes of time records and links, so that pages know when to read them again. */
  const [version, count] = useState(0);
  const latest = useRef(state);
  const request = useRef(0);
  async function load() {
    const id = ++request.current, next = await invoke<TimingState>("timing_state");
    if (id !== request.current) return;
    latest.current = next;
    set(next);
    tick(Date.now());
    count(n => n + 1);
  }
  useEffect(() => {
    const read = () => void load().catch(library.failed);
    const off = listen("timing-changed", read);
    read();
    return () => { ++request.current; void off.then(stop => stop()); };
  }, []);

  const going = state.running?.since != null;
  useEffect(() => {
    if (!going) return;
    let checking = false;
    const timer = setInterval(() => {
      tick(Date.now());
      const { running, beat } = latest.current;
      if (checking || !running?.since || Date.now() - Math.max(beat, running.since * 1000) < QUIET) return;
      checking = true;
      // The page's copy of the beat is old. Ask before stepping in
      void (async () => {
        const fresh = await invoke<TimingState>("timing_state");
        latest.current = fresh;
        if (fresh.running?.since && Date.now() - Math.max(fresh.beat, fresh.running.since * 1000) > QUIET) await invoke("timing_tick");
      })().catch(() => {}).finally(() => { checking = false; });
    }, 1000);
    return () => clearInterval(timer);
  }, [going]);

  /** undefined: it failed, and the user has been told. */
  async function send<T>(command: string, args?: Record<string, unknown>): Promise<T | null | undefined> {
    try {
      return await invoke<T>(command, args) ?? null;
    } catch (e) {
      library.failed(e);
      await load().catch(() => {});
    }
  }
  const running = state.running;
  /** The user may have been at it for a while before they pressed start. `began` is since when. */
  function offer(began: number | null) {
    if (began) library.say({
      text: tr("开始计时前的 {time}也算进来？").replace("{time}", duration(Date.now() / 1000 - began)), offer: true,
      button: tr("从 {date} 起").replace("{date}", timeOf(began)), action: () => void send("timing_earlier"),
    });
  }
  return {
    running, going, version, times: state.times,
    /** Of the running timer, in seconds. */
    spent: running ? elapsed(running, now) : 0,
    /** All time recorded on a task, with the running timer. */
    timeOf: (taskId: string) => (state.times[taskId] ?? 0) + (running?.taskId === taskId ? elapsed(running, now) : 0),
    async start(taskId: string) {
      const before = running && running.taskId !== taskId ? running : null, began = await send<number>("timing_start", { taskId });
      if (began === undefined) return;
      await library.refresh().catch(library.failed);
      if (before) library.notify(tr("「{name}」的计时已保存").replace("{name}", () => before.title));
      offer(began);
    },
    async toggle() { offer(await send<number>("timing_toggle") ?? null); },
    async stop() {
      const kept = await send<number>("timing_stop");
      if (kept == null) return;
      library.notify(kept ? tr("已记录 {time}").replace("{time}", duration(kept)) : tr("不到 1 分钟，没有保存"));
    },
    remind: (minutes: number) => send("timing_remind", { minutes }),
    add: (args: { taskId: string; from: number; until: number }) => send<LogRow>("log_add", args),
    async removeLog(log: LogRow) {
      if (await send("log_remove", { id: log.id }) !== undefined) library.notify(tr("已删除这段计时"), () => void send("log_restore", { log }));
    },
    send,
  };
}

/** So long after a start, the time before it is no longer offered. */
const OFFERED = 1800;
/** The timer at the top of every page. */
export function TimerChip() {
  const { running, going, spent, times, toggle, stop, remind, send } = useTiming(), library = useLibrary();
  const [menu, open] = useState<Spot>();
  if (!running) return null;
  const task = library.all.find(t => t.id === running.taskId), title = task?.title ?? running.title;
  const list = library.places.get(task?.listId ?? running.listId);
  const left = running.remind && !running.reminded ? running.remind * 60 - spent : 0;
  const { earlier, since } = running, late = earlier && since && Date.now() / 1000 - since < OFFERED;
  // Minutes on this timer until the task has taken what the user expected
  const estimate = task?.estimate ?? 0, rest = Math.ceil(estimate - (times[running.taskId] ?? 0) / 60);
  const at = (minutes: number, text: string): MenuItem => ({ text, checked: running.remind === minutes, disabled: spent >= minutes * 60, act: () => void remind(minutes) });
  return <div className={"z-timer" + (going ? "" : " still")} role="group" aria-label={tr("正在计时")}>
    <button type="button" className="z-timer-task" title={title} onClick={() => library.select(running.taskId)}>
      <Swatch color={list?.isInbox ? "var(--primary)" : list?.color} />
      <span className="clip">{title}</span>
      <time role="timer">{clock(spent)}</time>
    </button>
    {late && <IconBtn name="History" size={15} label={tr("开始计时前的 {time}也算进来").replace("{time}", duration(earlier[1] - earlier[0]))} onClick={() => void send("timing_earlier")} />}
    <IconBtn name={going ? "Pause" : "Play"} size={15} label={tr(going ? "暂停计时" : "继续计时")} onClick={() => void toggle()} />
    <OpenButton name="AlarmClock" size={15} on={!!running.remind} open={open}
      label={left > 0 ? tr("{time} 后提醒").replace("{time}", duration(left)) : tr("计时提醒")} />
    <IconBtn name="Square" size={14} label={tr("结束并保存")} onClick={() => void stop()} />
    {menu && <Menu spot={menu} end label={tr("计时提醒")} close={() => open(undefined)} items={[
      ...(rest > 0 && rest <= 600 ? [at(rest, tr("用满预计的 {time}时提醒").replace("{time}", lengthText(estimate)))] : []),
      ...[25, 45, 60, 90].filter(minutes => minutes !== rest).map(minutes => at(minutes, tr("计时满 {m} 分钟时提醒").replace("{m}", String(minutes)))),
      "line", { text: tr("不提醒"), checked: !running.remind, act: () => void remind(0) },
    ]} />}
  </div>;
}
