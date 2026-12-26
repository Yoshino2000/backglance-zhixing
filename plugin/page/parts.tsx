// Small pieces the pages share.
import {
  useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode,
} from "react";
import { date, iso, md } from "../../src/lib/dates";
import { displayTime } from "../../src/lib/regional";
import { tr } from "../../src/locale";
import { Dot, I, type IconName } from "../../src/ui";

/** A length of time as Backglance writes it: 5 小时 12 分. */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60), hours = Math.floor(minutes / 60);
  return hours ? tr("{h} 小时 {m} 分").replace("{h}", String(hours)).replace("{m}", String(minutes % 60))
    : tr("{m} 分钟").replace("{m}", String(minutes));
}
const pad = (n: number) => String(n).padStart(2, "0");
/** The running timer: 4:05, 1:04:05. */
export function clock(seconds: number): string {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}
/** Wall time of an instant in seconds, as HH:MM. */
export function wall(at: number): string {
  const d = new Date(at * 1000);
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}
export const timeOf = (at: number) => displayTime(wall(at));
/** 10:00 – 11:30, or 10:00 – 11:30 AM. */
export function range(from: number, until: number): string {
  const [a, b] = [timeOf(from), timeOf(until)], half = / [AP]M$/.exec(b)?.[0];
  return (half && a.endsWith(half) ? a.slice(0, -half.length) : a) + " – " + b;
}
export const dateOf = (at: number) => iso(new Date(at * 1000));
/** A day, with its year when that is not the current one. */
export const dated = (day: string, today: string) => day.slice(0, 4) === today.slice(0, 4) ? md(day)
  : tr("{y} 年 {date}").replace("{y}", day.slice(0, 4)).replace("{date}", md(day));
/** A text with a date, or a time, in it. Two Chinese words meet without a space: 从 12 月 27 日起, but 从 9:30 起. */
export const withDate = (text: string, date: string) =>
  tr(text).replace(/\{(date|time)\}/, () => date).replace(/(?<=[\u4e00-\u9fff]) (?=[\u4e00-\u9fff])/g, "");
/** 12 月 21 日 – 27 日 */
export function weekText(first: string, last: string): string {
  const end = md(last);
  if (first.slice(0, 7) !== last.slice(0, 7)) return md(first) + " – " + end;
  // From the day on: "27 日", "27日", "27"
  return md(first) + " – " + end.slice(end.lastIndexOf(String(date(last).getDate())));
}

export function Card({ title, aside, className = "", children }: {
  title?: ReactNode; aside?: ReactNode; className?: string; children: ReactNode;
}) {
  return <section className={"z-card " + className}>
    {(title || aside) && <header><h2>{title}</h2>{aside}</header>}
    {children}
  </section>;
}

/** Backglance's choice between views of one card: words over a line. */
export function Views<T extends string>({ label, value, options, change }: {
  label: string; value: T; options: readonly (readonly [T, string, IconName?])[]; change: (value: T) => void;
}) {
  return <div className="z-views" role="group" aria-label={label}>
    {options.map(([key, text, icon]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => change(key)}>
      {icon && <I name={icon} size={14} />}{text}
    </button>)}
  </div>;
}

export function Bar({ value, color }: { value: number; color?: string }) {
  return <span className="z-meter"><i style={{ width: Math.min(100, Math.max(0, value * 100)) + "%", background: color }} /></span>;
}
export const Swatch = ({ color }: { color?: string }) => <i className="z-swatch" style={{ background: color || "var(--rest)" }} aria-hidden />;

export type Spot = { left: number; right: number; top: number; bottom: number };
export const spotOf = (element: Element): Spot => element.getBoundingClientRect();
export const spotAt = (x: number, y: number): Spot => ({ left: x, right: x, top: y, bottom: y });

/** Opens next to what was clicked, above everything else, and closes on any click outside. */
export function Popover({ spot, label, close, className = "", end = false, menu = false, children }: {
  spot: Spot; label: string; close: () => void; className?: string;
  /** Line up with the right edge of the spot instead of the left one. */
  end?: boolean; menu?: boolean; children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    const el = box.current!, opener = document.activeElement;
    // The top layer: inside an open dialog as well, and not cut off by the page's scrolling box
    el.showPopover();
    let y: number | undefined;
    const place = () => {
      const { offsetWidth: w, offsetHeight: h } = el;
      const x = end ? spot.right - w : spot.left;
      const below = spot.bottom + 6, above = spot.top - h - 6;
      // What is inside may grow later: that must not move what the pointer is on
      if (y === undefined) {
        y = below + h <= innerHeight - 8 || above < 8 ? below : above;
        // Nor may it shrink away from what was clicked, as when the user filters a list
        if (y === above && !menu) el.style.minHeight = `min(${h}px, 100vh - 16px)`;
      }
      el.style.left = Math.max(8, Math.min(x, innerWidth - w - 8)) + "px";
      el.style.top = Math.max(8, Math.min(y, innerHeight - h - 8)) + "px";
    };
    place();
    const size = new ResizeObserver(place);
    size.observe(el);
    if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>("[autofocus], button, input, select") ?? el).focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (el.contains(event.target as Node)) return;
      latest.current();
      // A click on the button that opened it closes it, and must not open it again
      if (opener instanceof HTMLButtonElement && opener.contains(event.target as Node)) document.addEventListener("click", click => {
        if (opener.contains(click.target as Node)) { click.preventDefault(); click.stopPropagation(); }
      }, { capture: true, once: true });
    };
    const keys = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      latest.current();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keys, true);
    window.addEventListener("resize", place);
    return () => {
      size.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("resize", place);
      if (el.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, [spot, end]);
  return <div ref={box} popover="manual" className={"z-popover " + className} role={menu ? "menu" : "dialog"} aria-label={label} tabIndex={-1}>
    {children}
  </div>;
}

/** An icon button that opens something beside itself. */
export function OpenButton({ name, label, on, open, size = 17, children }: {
  name: IconName; label: string; on?: boolean; open: (spot: Spot) => void; size?: number; children?: ReactNode;
}) {
  return <button type="button" className={"icon" + (on ? " on" : "")} title={label} aria-label={label} aria-haspopup="true"
    onClick={e => open(spotOf(e.currentTarget))}><I name={name} size={size} />{children}</button>;
}

type Item = {
  text: string; icon?: IconName; color?: string; note?: string; danger?: boolean; checked?: boolean; disabled?: boolean; act?: () => void;
  /** Takes the place of the menu, with a way back: more items, or something to fill in. */
  items?: MenuItem[]; form?: (close: () => void) => ReactNode;
};
export type MenuItem = Item | "line";
export function Menu({ spot, label, items, close, end }: { spot: Spot; label: string; items: MenuItem[]; close: () => void; end?: boolean }) {
  // Places, not items: these are new after every change
  const [path, walk] = useState<number[]>([]), box = useRef<HTMLDivElement>(null), back = () => walk(path.slice(0, -1));
  let here: Item | undefined, shown = items;
  for (const i of path) {
    const next = shown[i];
    if (!next || next === "line") break;
    here = next;
    shown = next.items ?? [];
  }
  // What was clicked is gone
  useEffect(() => { if (path.length) box.current!.querySelector<HTMLElement>("input, button:not(.z-menu-back, :disabled)")?.focus(); }, [path]);
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLInputElement) return;
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")], at = all.indexOf(document.activeElement as HTMLElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) all[(at + step + all.length) % all.length]?.focus();
    else if (event.key === "ArrowLeft" && here) back();
    else if (event.key === "ArrowRight" && all[at]?.ariaHasPopup) all[at].click();
    else return;
    event.preventDefault();
  }
  return <Popover spot={spot} label={label} close={close} end={end} menu className="z-menu">
    <div onKeyDown={keys} ref={box}>
      {here && <><button type="button" className="z-menu-back" onClick={back}><I name="ChevronLeft" size={14} /><span>{here.text}</span></button><hr /></>}
      {here?.form?.(close)}
      {shown.map((item, i) => item === "line" ? <hr key={i} /> : (
        <button key={path.length + "|" + i} type="button" role={item.checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={item.checked} aria-haspopup={item.items || item.form ? "menu" : undefined}
          className={item.danger ? "danger" : ""} disabled={item.disabled} onClick={() => {
            if (item.items || item.form) return walk([...path, i]);
            close();
            item.act?.();
          }}>
          {item.icon && <I name={item.icon} size={14} />}{item.color && <Dot color={item.color} />}
          <span className="clip">{item.text}</span>
          {item.note && <small>{item.note}</small>}
          {item.checked && <I name="Check" size={14} />}
          {(item.items || item.form) && <I name="ChevronRight" size={14} />}
        </button>
      ))}
    </div>
  </Popover>;
}
/** The last item of a menu of dates. */
export function DateForm({ value, save }: { value: string; save: (day: string) => void }) {
  const [day, set] = useState(value);
  return <div className="z-menu-date">
    <input type="date" value={day} min="1000-01-01" max="9999-12-31" aria-label={tr("日期")} onChange={e => set(e.target.value)}
      onKeyDown={e => { if (e.key === "Enter" && day) { e.preventDefault(); save(day); } }} />
    <button type="button" className="btn small primary" disabled={!day} onClick={() => save(day)}>{tr("确定")}</button>
  </div>;
}

/** One line of the settings. */
export function Setting({ title, help, children }: { title: string; help?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="z-setting">
    <label htmlFor={id}><b>{title}</b>{help && <small>{help}</small>}</label>
    {children(id)}
  </div>;
}
export function Switch({ title, help, value, change, disabled }: {
  title: string; help?: ReactNode; value: boolean; change: (on: boolean) => void; disabled?: boolean;
}) {
  return <Setting title={title} help={help}>{id =>
    <input id={id} type="checkbox" role="switch" className="switch" checked={value} disabled={disabled} onChange={e => change(e.target.checked)} />}
  </Setting>;
}

/** Calls `act` now and then while the page is in view. */
export function useEvery(seconds: number, act: () => void, on = true) {
  const latest = useRef(act);
  latest.current = act;
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => { if (!document.hidden) latest.current(); }, seconds * 1000);
    return () => clearInterval(timer);
  }, [seconds, on]);
}

/** Whether the page is at least this wide. */
export function useWide(width: number): boolean {
  const query = `(min-width: ${width}px)`;
  const [wide, set] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query), change = () => set(media.matches);
    change();
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, [query]);
  return wide;
}

/** What the user was doing survives the page: Backglance removes it whenever another one is opened. */
export function remember(key: string, value: unknown) {
  try { sessionStorage.setItem("zhixing." + key, JSON.stringify(value)); } catch { /* Only a convenience */ }
}
export function recall<T>(key: string): T | undefined {
  try { return JSON.parse(sessionStorage.getItem("zhixing." + key) ?? "null") ?? undefined; } catch { return undefined; }
}
