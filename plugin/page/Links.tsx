// Which project the time in an app, a category, a website or a window belongs to, and since when.
import { useEffect, useMemo, useState } from "react";
import type { ListItem } from "../../src/api";
import { tr } from "../../src/locale";
import { Dot, I } from "../../src/ui";
import type { Category } from "../backend/activity";
import { isRule, linksOn, nameOf, sourceFor, type Links } from "../backend/links";
import type { LinkRow, Period } from "../backend/state";
import { recentWindows, type Recent } from "../shim/host";
import { usePermissions } from "./days";
import { useLibrary } from "./library";
import { Card, dated, Popover, spotOf, withDate, type Spot } from "./parts";
import { useSources, type Source } from "./sources";
import { useTiming } from "./timing";

const TITLES = "focus.title";
/** Backglance tells of another app or web page, but not of another window of the same app. */
const WHEN_READ = "标题在切换应用或网页时更新。在同一个应用里直接换窗口，仍按之前的标题算。";
/** Shorter words would be in the title of almost any window. */
const wordy = (text: string) => Array.from(text.trim()).length > 1;
const isSite = (text: string) => /^[^\s.]+(\.[^\s.]+)+$|^localhost$/.test(nameOf(sourceFor("site", text)));

type Days = Pick<Period, "from" | "until">;
function useLink() {
  const timing = useTiming(), library = useLibrary();
  /** Gives days to a project or to none, tells the user, and offers to undo it. `instead`: the days it had until now. */
  return async (source: string, name: string, list: ListItem | null, days: Partial<Days>, instead?: Days) => {
    const link = await timing.send<LinkRow>("set_link", { source, listId: list?.id ?? null, ...days, instead });
    if (!link) return;
    const text = instead ? "「{name}」的起止日期已更新" : list ? days.from ? "「{name}」从 {date} 起归到「{project}」" : "「{name}」已归到「{project}」"
      : days.from ? "「{name}」从 {date} 起不再归到项目" : "「{name}」不再归到项目";
    library.notify(withDate(text, days.from ? dated(days.from, library.today) : "").replace("{name}", () => name).replace("{project}", () => list?.name ?? ""),
      () => void timing.send("restore_link", { link }));
  };
}

/** Words to look for, taken from the titles of the windows that were in front lately. */
export function wordsIn(recent: readonly Recent[]): string[] {
  const found = new Map<string, number>();
  for (const { title, app } of recent) for (const part of title.replace(/[\u200b-\u200f\u202a-\u202e]/g, "").split(/\s+[-–—|·•]\s+|\s*[｜丨]\s*/)) {
    const text = part.trim(), a = text.toLowerCase(), b = app.toLowerCase();
    // The name of the program says nothing about the work
    if (!wordy(text) || text.length > 40 || a.includes(b) || b.includes(a) || /^(google chrome|microsoft ?edge|mozilla firefox|visual studio code|personal|个人)$/i.test(text)) continue;
    found.set(text, (found.get(text) ?? 0) + 1);
  }
  return [...found].sort((a, b) => b[1] - a[1]).map(([text]) => text).slice(0, 6);
}
function useRecent(on: boolean): Recent[] {
  const [list, set] = useState<Recent[]>([]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void recentWindows().then(found => { if (live) set(found); });
    return () => { live = false; };
  }, [on]);
  return list;
}

/** What a rule looks for, in words. */
export const ruleText = (source: string) =>
  tr(source.startsWith("site:") ? "网站 {name}" : "标题里有「{name}」").replace("{name}", () => nameOf(source));

/** Gives an app, everything in a category, a website, or windows with some words in their title to a project. */
export function LinkPopover({ app, category, rule, date, links, spot, close }: {
  app: string; category: Category | null; rule?: string;
  /** The first day the user is looking at. */
  date: string; links: Links; spot: Spot; close: () => void;
}) {
  const library = useLibrary(), allowed = usePermissions(), link = useLink();
  const now = linksOn(links, date), byApp = app && "app:" + app, byCategory = category && "category:" + category.id;
  const options: [string, string][] = [
    ...(rule ? [[rule, ruleText(rule)]] : []), ...(byApp ? [[byApp, tr("只归应用 {name}").replace("{name}", () => app)]] : []),
    ...(byCategory ? [[byCategory, tr("整个分类 {name}").replace("{name}", () => category!.name)]] : []),
  ] as [string, string][];
  /** Empty: a rule that is still to be written. */
  const [source, choose] = useState(rule ?? (byCategory && !now[byApp] && now[byCategory] ? byCategory : options[0][0]));
  const [kind, look] = useState<"title" | "site">("title"), [text, type] = useState(""), [start, begin] = useState<string | null>();
  const readable = !allowed || allowed.includes(TITLES), recent = useRecent(!source && readable);
  const hints = kind === "title" ? wordsIn(recent) : [...new Set(recent.flatMap(r => r.host ?? []))].slice(0, 6);
  // What already belongs to a project changes from the day the user looks at. The rest counts as a whole
  const from = !source ? library.today : start === undefined ? links[source] ? date : null : start;
  const current = now[source], ready = !!source || (kind === "title" ? wordy(text) : isSite(text)), [before, after] = tr("从 {date} 起").split("{date}");
  function give(list: ListItem | null) {
    close();
    const id = source || sourceFor(kind, text);
    void link(id, isRule(id) ? nameOf(id) : id === byCategory ? category!.name : app, list, { from });
  }
  return <Popover spot={spot} end label={tr("归到项目")} close={close} className="z-link">
    <b>{tr("归到项目")}</b>
    <div className="z-which" role="radiogroup" aria-label={tr("范围")}>
      {options.map(([key, label]) => <label key={key}><input type="radio" checked={source === key} onChange={() => { choose(key); begin(undefined); }} /><span className="clip">{label}</span></label>)}
      <label className={readable ? "" : "off"}><input type="radio" checked={!source} disabled={!readable} onChange={() => choose("")} /><span className="clip">{tr("按窗口标题或网站")}</span></label>
      {!readable && <small>{tr("没有允许知行读取窗口标题，可以在 Backglance 的插件设置里更改。")}</small>}
      {!source && <div className="z-rule">
        <select aria-label={tr("匹配方式")} value={kind} onChange={e => { look(e.target.value as "title" | "site"); type(""); }}>
          <option value="title">{tr("标题里有")}</option><option value="site">{tr("网站是")}</option>
        </select>
        <input autoFocus key={kind} value={text} maxLength={200} aria-label={tr(kind === "title" ? "标题里有" : "网站是")} placeholder={kind === "title" ? tr("书名、仓库名、文件名…") : "github.com"} onChange={e => type(e.target.value)} />
        {hints.length > 0 && <div className="z-hints"><small>{tr("最近的窗口：")}</small>{hints.map(h => <button type="button" key={h} className="pill" onClick={() => type(h)}><span className="clip">{h}</span></button>)}</div>}
      </div>}
    </div>
    {source ? <div className="z-which" role="radiogroup" aria-label={tr("从哪天算起")}>
      <label><input type="radio" checked={from === null} onChange={() => begin(null)} /><span>{tr("以前的也算")}</span></label>
      <label><input type="radio" checked={from !== null} onChange={() => begin(date)} /><span>{before}</span>
        <input type="date" aria-label={tr("从哪天算起")} value={from ?? date} max={library.today} onChange={e => { if (e.target.value) begin(e.target.value); }} /><span>{after}</span></label>
    </div> : <small>{tr(kind === "title" ? "从现在起算，以前的窗口标题没有保存。" : "从现在起算，以前的网站没有保存。")}{kind === "title" && <><br />{tr(WHEN_READ)}</>}</small>}
    <div className="z-options">
      {library.projects.map(p => <button type="button" key={p.id} disabled={!ready} onClick={() => give(p)}>
        <Dot color={p.color} /><span className="clip">{p.name}</span>{p.id === current && <I name="Check" size={14} />}
      </button>)}
      {source && links[source] && <button type="button" onClick={() => give(null)}><I name="X" size={13} />{tr("不归到项目")}</button>}
      {!library.projects.length && <p>{tr("还没有项目。先在「项目」里新建一个。")}</p>}
    </div>
  </Popover>;
}

// ---------------------------------------------------------------- on the page of a project

/** What needs no word: an app. */
const notes: Record<string, string> = { category: "分类", site: "网站", title: "标题" };
const kindOf = (key: string) => { const note = notes[key.slice(0, key.indexOf(":"))]; return note ? tr(note) : ""; };

function daysText({ from, until }: Period, today: string): string {
  if (from && until) return from === until ? dated(from, today) : dated(from, today) + " – " + dated(until, today);
  return from ? withDate("从 {date} 起", dated(from, today)) : until ? withDate("到 {date} 为止", dated(until, today)) : "";
}

type Mine = Source & { period: Period };
export function ProjectLinks({ list, links, still }: { list: ListItem; links: Links; still: boolean }) {
  const { today, places } = useLibrary(), link = useLink(), sources = useSources(), allowed = usePermissions();
  const [adding, add] = useState<Spot>(), [text, type] = useState(""), [editing, edit] = useState<{ mine: Mine; spot: Spot }>();
  const now = useMemo(() => linksOn(links, today), [links, today]);
  const nameFor = (key: string): Source => ({ ...sources?.find(s => s.key === key) ?? { key, name: nameOf(key) }, note: kindOf(key) });
  const mine = Object.entries(links).flatMap(([key, periods]) => periods.filter(p => p.listId === list.id).map((period): Mine => ({ ...nameFor(key), period })))
    // What still counts comes first
    .sort((a, b) => (b.period.until ?? "9999").localeCompare(a.period.until ?? "9999"));
  const words = text.trim(), found = (sources ?? []).filter(s => now[s.key] !== list.id && (!words || s.name.toLocaleLowerCase().includes(words.toLocaleLowerCase())));
  const readable = !allowed || allowed.includes(TITLES);
  const rules = readable ? [...(isSite(words) ? [sourceFor("site", words)] : []), ...(wordy(words) ? [sourceFor("title", words)] : [])].filter(key => now[key] !== list.id) : [];
  const take = (key: string, name: string) => {
    add(undefined);
    // Days that another project had stay with it
    void link(key, name, list, { from: isRule(key) || links[key] ? today : null });
  };
  return <Card title={tr("关联的应用和窗口")} aside={!still && <button type="button" className="link" onClick={e => { type(""); add(spotOf(e.currentTarget)); }}><I name="Plus" size={14} />{tr("关联")}</button>}>
    <p>{tr(still ? "项目归档后，这些应用和窗口的时间不再算进来。" : "用它们的时间算作这个项目的时间。给别的任务计时的时候不算。")}</p>
    {mine.length > 0 && <div className="z-chips">{mine.map(m => {
      const when = daysText(m.period, today), over = !!m.period.until && m.period.until < today;
      const content = <><Dot color={m.color ?? "var(--rest)"} /><span className="clip">{m.name}</span><small>{[m.note, when].filter(Boolean).join(" · ")}</small></>;
      const key = m.key + (m.period.from ?? "");
      return still ? <span key={key} className={over ? "over" : ""}>{content}</span>
        : <button type="button" key={key} className={over ? "over" : ""} title={tr("改起止日期")} onClick={e => edit({ mine: m, spot: spotOf(e.currentTarget) })}>{content}<I name="ChevronDown" size={12} /></button>;
    })}</div>}
    {adding && <Popover spot={adding} end label={tr("关联")} close={() => add(undefined)} className="z-link">
      <label className="z-find"><I name="Search" size={14} /><input autoFocus value={text} maxLength={200} onChange={e => type(e.target.value)} aria-label={tr("应用、分类、网站或标题里的字")} placeholder={tr("应用、分类、网站或标题里的字")} /></label>
      <div className="z-options">
        {rules.map(key => <button type="button" key={key} onClick={() => take(key, nameOf(key))}><I name="AlignLeft" size={14} /><span className="clip">{ruleText(key)}</span><small>{tr("从今天起")}</small></button>)}
        {found.slice(0, 80).map(s => {
          const other = now[s.key] && places.get(now[s.key]);
          return <button type="button" key={s.key} onClick={() => take(s.key, s.name)}>
            <Dot color={s.color ?? "var(--rest)"} /><span className="clip">{s.name}</span><small>{other ? tr("现在归{project}").replace("{project}", () => other.name) : s.note}</small></button>;
        })}
        {!found.length && !rules.length && <p>{tr(!sources ? "没有允许知行读取应用和分类。" : "没有匹配的应用或分类")}</p>}
      </div>
      {rules.some(key => key.startsWith("title:")) && <small>{tr(WHEN_READ)}</small>}
      {!readable && <small>{tr("没有允许知行读取窗口标题，可以在 Backglance 的插件设置里更改。")}</small>}
    </Popover>}
    {editing && <PeriodPopover {...editing} list={list} close={() => edit(undefined)} />}
  </Card>;
}

/** The days on which something counts for the project. */
function PeriodPopover({ mine: { key, name, note, period }, list, spot, close }: { mine: Mine; list: ListItem; spot: Spot; close: () => void }) {
  const { today } = useLibrary(), link = useLink();
  const [from, setFrom] = useState(period.from ?? ""), [until, setUntil] = useState(period.until ?? "");
  const wrong = !!from && (from > today || (!!until && until < from)), days: Days = { from: period.from, until: period.until };
  const running = (!period.from || period.from < today) && (!period.until || period.until >= today);
  const act = (to: ListItem | null, next: Days, instead?: Days) => { close(); void link(key, name, to, next, instead); };
  return <Popover spot={spot} label={name} close={close} className="z-link">
    <b>{name} <span>{note}</span></b>
    <div className="z-days">
      <label>{tr("从")}<input type="date" value={from} max={today} onChange={e => setFrom(e.target.value)} /></label>
      <label>{tr("到")}<input type="date" value={until} min={from} onChange={e => setUntil(e.target.value)} /></label>
    </div>
    <small className={wrong ? "danger" : ""}>{tr(wrong ? "请检查起止日期。" : "空着表示不限。")}</small>
    <div className="z-acts">
      <button type="button" className="btn small primary" disabled={wrong || (from === (period.from ?? "") && until === (period.until ?? ""))}
        onClick={() => act(list, { from: from || null, until: until || null }, days)}>{tr("保存")}</button>
      {running && <button type="button" className="btn small" onClick={() => act(null, { from: today, until: period.until })}>{tr("从今天起不算")}</button>}
      <button type="button" className="btn small" onClick={() => act(null, days)}>{tr("取消关联")}</button>
    </div>
  </Popover>;
}
