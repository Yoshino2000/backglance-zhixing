// The frame of the plugin's page: opening the library, the bar at the top, and what lies over the pages.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as api from "../../src/api";
import type { Appearance, TaskDetail } from "../../src/api";
import { CalendarPreferences } from "../../src/calendarPreferences";
import { Composer, Detail } from "../../src/Editor";
import { hasVolatileDrafts } from "../../src/lib/noteDraft";
import { errorText, readWorkspace, type Snapshot } from "../../src/lib/recovery";
import { setLocale, tr } from "../../src/locale";
import { WorkspaceLoading } from "../../src/Recovery";
import { TaskExtras } from "../../src/TaskScheduleFields";
import { CompletionPreview, I, IconBtn, type IconName } from "../../src/ui";
import { CalendarPage } from "./Calendar";
import { Extras } from "./Extras";
import { LibraryProvider, Toast, useLibrary, useLibraryState } from "./library";
import { OpenError } from "./OpenError";
import { Menu, OpenButton, recall, remember, type Spot } from "./parts";
import { Projects } from "./Projects";
import { Reminders } from "./Reminders";
import { Review, type View } from "./Review";
import { Search } from "./Search";
import { Settings } from "./Settings";
import { TaskTime, TaskTimer } from "./TaskTime";
import { Tasks } from "./Tasks";
import { useAppearance } from "./theme";
import { TimerChip, TimingProvider, useTimingState } from "./timing";
import { Today } from "./Today";
import { Trash } from "./Trash";

export type Route =
  | { page: "today" | "tasks" | "calendar" | "trash" | "settings" }
  | { page: "projects"; id?: string }
  | { page: "review"; date?: string; view?: View };
export type Go = (route: Route) => void;

const tabs: [Route["page"], string, IconName][] = [
  ["today", "今天", "Sun"], ["tasks", "任务", "ListTodo"], ["calendar", "日历", "CalendarDays"],
  ["projects", "项目", "FolderKanban"], ["review", "回看", "History"],
];

type Opened = { snapshot: Snapshot; restored: boolean };
export function App() {
  const [state, set] = useState<Opened | { error: string; appearance?: Appearance }>();
  const [switching, move] = useState(false), [attempt, retry] = useState(0);
  const target = useRef<string>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      let appearance: Appearance | undefined;
      try {
        const status = await api.recoveryStatus();
        if (!status.ready) throw status.error;
        const snapshot = await readWorkspace(target.current);
        appearance = snapshot.appearance;
        if (appearance.language) setLocale(appearance.language);
        api.acceptWorkspace(snapshot.boot.workspaceId);
        if (live) set({ snapshot, restored: !!target.current });
        target.current = undefined;
      } catch (e) {
        if (live) set({ error: errorText(e), appearance });
      } finally {
        if (live) move(false);
      }
    })();
    return () => { live = false; };
  }, [attempt]);
  const again = () => { set(undefined); retry(n => n + 1); };
  if (!state) return <WorkspaceLoading switching={switching} error="" retry={again} />;
  if ("error" in state) return <OpenError error={state.error} appearance={state.appearance} retry={again} />;
  return <CalendarPreferences key={state.snapshot.boot.workspaceId}>
    <Workspace data={state.snapshot} restored={state.restored}
      publish={snapshot => set(old => old && "snapshot" in old && old.snapshot.boot.workspaceId === snapshot.boot.workspaceId ? { ...old, snapshot } : old)}
      enter={id => { target.current = id; move(true); again(); }} />
  </CalendarPreferences>;
}

function Workspace({ data, restored, publish, enter }: {
  data: Snapshot; restored: boolean; publish: (next: Snapshot) => void; enter: (id: string) => void;
}) {
  useAppearance(data.appearance);
  const library = useLibraryState(data, restored, publish), timing = useTimingState(library);
  const [route, setRoute] = useState<Route>(() => {
    const last = recall<Route & { on: string }>("route");
    // Yesterday's page is not where to start today
    return last && last.on === library.today ? last : { page: "today" };
  });
  const [searching, search] = useState(false), [adding, add] = useState(false);
  const main = useRef<HTMLElement>(null);
  const go: Go = next => {
    setRoute(next);
    remember("route", { ...next, on: library.today });
    library.select("");
    main.current?.scrollTo(0, 0);
  };

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (hasVolatileDrafts()) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (e.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || document.querySelector("dialog[open], [popover]:popover-open")) return;
      const key = e.key.toLowerCase(), typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (key === "k") search(true);
      else if (key === "n") add(true);
      else if (key === "z" && !typing) library.undo();
      else if (/^[1-5]$/.test(key)) go({ page: tabs[Number(key) - 1][0] } as Route);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  let page: ReactNode;
  if (route.page === "today") page = <Today go={go} />;
  else if (route.page === "tasks") page = <Tasks />;
  else if (route.page === "calendar") page = <CalendarPage go={go} />;
  else if (route.page === "projects") page = <Projects key={route.id ?? ""} id={route.id} go={go} />;
  else if (route.page === "review") page = <Review date={route.date} view={route.view} go={go} />;
  else if (route.page === "trash") page = <Trash />;
  else page = <Settings enter={enter} />;

  return <LibraryProvider value={library}><TimingProvider value={timing}><CompletionPreview.Provider value={library.previews}><TaskExtras.Provider value={Extras}>
    <div className="z-app" onClickCapture={library.guard}>
      <TopBar route={route} go={go} search={() => search(true)} add={() => add(true)} />
      <main className="scroll" ref={main} key={route.page}>{page}</main>
      <TaskDialog />
      {searching && <Search go={go} close={() => search(false)} />}
      {adding && <Composer auto lists={library.lists} taskRecognition={library.recognition} close={() => add(false)}
        save={async (...task) => {
          const ok = await library.creator({ today: route.page === "today" })(...task);
          if (ok) add(false);
          return ok;
        }} message={library.message && <Toast />} />}
      {!library.selected && !adding && <Toast />}
    </div>
  </TaskExtras.Provider></CompletionPreview.Provider></TimingProvider></LibraryProvider>;
}

function TopBar({ route, go, search, add }: { route: Route; go: Go; search: () => void; add: () => void }) {
  const { data: { jobs } } = useLibrary();
  const [menu, open] = useState<Spot>(), [bell, ring] = useState<Spot>();
  return <header className="z-bar">
    <nav className="z-tabs" aria-label={tr("页面")}>
      {tabs.map(([page, label, icon]) => <button type="button" key={page} aria-current={route.page === page ? "page" : undefined}
        title={tr(label)} onClick={() => go({ page } as Route)}>
        <I name={icon} size={15} /><span>{tr(label)}</span>
      </button>)}
    </nav>
    <TimerChip />
    <div className="z-tools">
      <button type="button" className="icon" title={tr("搜索") + " Ctrl K"} aria-label={tr("搜索")} onClick={search}><I name="Search" size={17} /></button>
      <OpenButton name="Bell" label={tr("提醒") + (jobs.length ? " " + jobs.length : "")} on={!!bell} open={ring}>
        {jobs.length > 0 && <span className="z-count">{jobs.length > 99 ? "99+" : jobs.length}</span>}
      </OpenButton>
      <OpenButton name="Ellipsis" label={tr("更多")} size={18} on={!!menu || route.page === "settings" || route.page === "trash"} open={open} />
    </div>
    {bell && <Reminders spot={bell} close={() => ring(undefined)} />}
    {menu && <Menu spot={menu} end label={tr("更多")} close={() => open(undefined)} items={[
      { text: tr("添加任务") + "　Ctrl N", icon: "Plus", act: add },
      { text: tr("回收站"), icon: "Trash2", act: () => go({ page: "trash" }) },
      { text: tr("设置"), icon: "Settings", act: () => go({ page: "settings" }) },
    ]} />}
  </header>;
}

/** The details of the selected task, over any page. */
function TaskDialog() {
  const library = useLibrary(), { selected, select, data } = library;
  const [task, show] = useState<TaskDetail>();
  const known = useMemo(() => !!selected && library.all.some(t => t.id === selected), [selected, library.all]);
  useEffect(() => {
    if (!known) {
      if (selected) select("");
      show(undefined);
      return;
    }
    let live = true;
    api.getTask(selected).then(t => { if (live) show(t); }, e => { if (live) library.failed(e); });
    return () => { live = false; };
  }, [selected, known, data]);
  if (!task || task.id !== selected) return null;
  const { id } = task;
  return <Detail key={id} task={task} workspaceId={data.boot.workspaceId} lists={library.lists}
    save={p => library.patch(id, p)} saveNotes={p => library.saveNotes(id, p)} toggle={() => library.toggle(task)}
    lead={<TaskTimer task={task} />} more={<TaskTime task={task} />}
    remove={() => library.remove(id)} close={() => select("")} message={library.message && <Toast />}
    step={title => library.editSteps(() => api.addStep(id, title))} check={step => void library.editSteps(() => api.toggleStep(step))}
    editStep={(step, p) => library.editSteps(() => api.editStep(step, p))} />;
}

export function Back({ label, act }: { label: string; act: () => void }) {
  return <span className="z-back"><IconBtn name="ArrowLeft" label={label} onClick={act} /></span>;
}
