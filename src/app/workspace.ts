// A window's workspace: which project and thread it shows, each project's
// tabs (put away as they were when another project shows, as workspace.rs's
// ProjectView), the panels, and where back and forward go. One per window,
// as a module-level store; the backend knows only the place (show_thread).
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc, projectsStore, settingsStore, Store, useStore, type Path, type ProjectId, type ProjectView as Project, type ThreadId } from "../ipc";
import { disposeTerminal } from "../terminal/terminal-view";
import { fixed, fromSaved, sameTab, savedTabs, tabKey, type Tab, type TabKind } from "./tabs";

export type Side = "context" | "changes" | "files";
export const SIDES: Side[] = ["context", "changes", "files"];
export const SIDE_TITLE: Record<Side, string> = { context: "Context", changes: "Changes", files: "Files" };

/** What a project had showing, put back when it shows again. */
export interface ProjectTabs {
  tabs: Tab[];
  /** The tab on show, by id. */
  active: number;
  thread: ThreadId | null;
  /** Folders open in the Files page's tree. */
  expanded: Path[];
}

/** Somewhere back and forward go. */
export interface Place {
  project: ProjectId;
  thread: ThreadId | null;
  tab: TabKind;
}

/** A search hit to scroll the transcript to, once the chat shows `thread`. */
export interface Reveal {
  thread: ThreadId;
  block: number;
  nth: number;
  /** Bumped per request, so the same hit can be asked for twice. */
  seq: number;
}

export interface WorkspaceState {
  project: ProjectId | null;
  views: Record<ProjectId, ProjectTabs>;
  threadsOpen: boolean;
  sideOpen: boolean;
  side: Side;
  /** The threads panel's and the inspector's widths, as dragged. */
  widths: [number, number];
  /** The usage dashboard over the workspace ("✦ Chat" toggles it). */
  dashboard: boolean;
  back: Place[];
  forward: Place[];
  reveal: Reveal | null;
}

export const store = new Store<WorkspaceState>({
  project: null,
  views: {},
  threadsOpen: true,
  sideOpen: true,
  side: "context",
  widths: [260, 288],
  dashboard: false,
  back: [],
  forward: [],
  reveal: null,
});

export const useWorkspace = () => useStore(store);
const get = () => store.get();
const update = (patch: Partial<WorkspaceState>) => store.set({ ...get(), ...patch });

let nextTab = 1;
const newTab = (kind: TabKind, pinned = false): Tab => ({ id: nextTab++, kind, pinned });

// ── Reading ─────────────────────────────────────────────────────────────────

export function currentProject(): Project | null {
  const id = get().project;
  return projectsStore.get().find((p) => p.id === id) ?? null;
}

export function view(project = get().project): ProjectTabs | null {
  return project == null ? null : (get().views[project] ?? null);
}

export function activeTab(): Tab | null {
  const v = view();
  return v?.tabs.find((t) => t.id === v.active) ?? null;
}

export const currentThread = () => view()?.thread ?? null;

/** The project's folders: its own, then any added. */
export const roots = (p: Project | null): Path[] => (p?.path ? [p.path, ...p.folders.filter((f) => f !== p.path)] : []);

function setView(project: ProjectId, next: ProjectTabs) {
  update({ views: { ...get().views, [project]: next } });
  noteTabs(project);
}

function place(): Place | null {
  const s = get();
  const tab = activeTab();
  if (s.project == null || !tab) return null;
  return { project: s.project, thread: view()?.thread ?? null, tab: tab.kind };
}

/** Remember where we are before going somewhere else, for Back. */
function leave() {
  const here = place();
  if (!here) return;
  const back = get().back;
  const last = back[back.length - 1];
  if (last && last.project === here.project && last.thread === here.thread && sameTab(last.tab, here.tab)) return;
  update({ back: [...back.slice(-49), here], forward: [] });
}

// ── Projects and threads ────────────────────────────────────────────────────

/** Show a project: as it was left, or, the first time, on the thread the
 *  backend picks with the tabs it had last launch. */
export async function selectProject(id: ProjectId, opts: { thread?: ThreadId; history?: boolean } = {}) {
  const s = get();
  if (s.dashboard) update({ dashboard: false });
  if (s.project === id && opts.thread == null) return;
  if (opts.history !== false) leave();
  const first = !s.views[id];
  if (first) {
    const chat = newTab({ kind: "chat" });
    update({ views: { ...get().views, [id]: { tabs: [chat], active: chat.id, thread: null, expanded: [] } } });
  }
  update({ project: id });
  setTitle();
  const kept = get().views[id].thread;
  let thread = opts.thread ?? kept;
  if (thread == null) {
    try {
      thread = await ipc.openProject(id);
    } catch {
      return;
    }
  }
  selectThread(thread, { history: false, keepTab: !first && opts.thread == null });
  if (first) restoreTabs(id);
}

/** Show a thread of the current project, on the chat tab unless `keepTab`. */
export function selectThread(thread: ThreadId, opts: { history?: boolean; keepTab?: boolean } = {}) {
  const s = get();
  if (s.project == null) return;
  const v = s.views[s.project];
  if (!v) return;
  if (s.dashboard) update({ dashboard: false });
  if (opts.history !== false && v.thread !== thread) leave();
  // A subagent's tab belongs to the thread that started it.
  const tabs = v.thread === thread ? v.tabs : v.tabs.filter((t) => t.kind.kind !== "subagent");
  const chat = tabs.find((t) => t.kind.kind === "chat")!;
  const active = opts.keepTab && tabs.some((t) => t.id === v.active) ? v.active : chat.id;
  setView(s.project, { ...v, tabs, thread, active });
  ipc.showThread(thread).catch(() => {});
}

/** A fresh thread at the top of the project (or its untouched one), shown. */
export async function newThread() {
  const project = get().project;
  if (project == null) return;
  const thread = await ipc.newThread(project);
  selectThread(thread);
  focusComposer(thread);
}

/** Go where a thread is, in whichever project holds it. */
export async function goToThread(project: ProjectId, thread: ThreadId, reveal?: { block: number; nth: number }) {
  if (get().project !== project) await selectProject(project, { thread });
  else selectThread(thread);
  if (reveal) update({ reveal: { thread, ...reveal, seq: (get().reveal?.seq ?? 0) + 1 } });
}

// ── Tabs ────────────────────────────────────────────────────────────────────

export interface OpenOptions {
  /** Show it (the default); false opens it behind. */
  show?: boolean;
  /** Pinned, as a terminal starts. */
  pinned?: boolean;
  /** Part of a jump (a link, a definition): Back returns to where it was from. */
  jump?: boolean;
  /** In this window even if a window of its own holds it (it's coming back from there). */
  here?: boolean;
}

/** What windows of their own hold (popouts.ts fills these in): opening one of those brings its window forward instead. */
export const elsewhere: { holds: (kind: TabKind) => boolean; show: (kind: TabKind) => void } = { holds: () => false, show: () => {} };

/** Open a tab, or show it if it's open already. A terminal starts pinned, at
 *  the end of the pinned run beside the chat; anything else goes last. */
export function openTab(kind: TabKind, opts: OpenOptions = {}): number | null {
  const s = get();
  if (s.project == null) return null;
  const v = s.views[s.project];
  if (!v) return null;
  // Already in a window of its own: bring that forward instead (workspace.rs's open).
  if (!opts.here && elsewhere.holds(kind)) {
    elsewhere.show(kind);
    return null;
  }
  if (s.dashboard) update({ dashboard: false });
  const show = opts.show !== false;
  const found = v.tabs.find((t) => sameTab(t.kind, kind));
  if (found) {
    // Same tab, maybe somewhere else in it (a commit graph at another commit).
    const changed = JSON.stringify(found.kind) !== JSON.stringify(kind);
    if (show && found.id !== v.active && opts.jump) leave();
    if (changed || (show && found.id !== v.active)) {
      const tabs = changed ? v.tabs.map((t) => (t.id === found.id ? { ...t, kind } : t)) : v.tabs;
      setView(s.project, { ...v, tabs, active: show ? found.id : v.active });
    }
    return found.id;
  }
  if (opts.jump && show) leave();
  const pinned = opts.pinned ?? kind.kind === "terminal";
  const tab = newTab(kind, pinned);
  const tabs = [...v.tabs];
  if (pinned) tabs.splice(tabs.filter(fixed).length, 0, tab);
  else tabs.push(tab);
  setView(s.project, { ...v, tabs, active: show ? tab.id : v.active });
  return tab.id;
}

/** Open a tab in `project`'s tabs, showing or not: the current project's as
 *  openTab does, another's put away with it. False when that project hasn't
 *  shown in this window yet (it has no tabs to add to). */
export function openTabIn(project: ProjectId, kind: TabKind, opts: OpenOptions = {}): boolean {
  const s = get();
  if (s.project === project) return openTab(kind, opts) != null;
  const v = s.views[project];
  if (!v) return false;
  if (v.tabs.some((t) => sameTab(t.kind, kind))) return true;
  setView(project, { ...v, tabs: [...v.tabs, newTab(kind)] });
  return true;
}

/** Change what a tab holds in place (a git diff whose file moved between staged and unstaged); an open tab of that kind goes. */
export function replaceTab(id: number, kind: TabKind) {
  const project = get().project;
  const v = view();
  if (project == null || !v || !v.tabs.some((t) => t.id === id)) return;
  const tabs = v.tabs.filter((t) => t.id === id || !sameTab(t.kind, kind)).map((t) => (t.id === id ? { ...t, kind } : t));
  const active = tabs.some((t) => t.id === v.active) ? v.active : id;
  setView(project, { ...v, tabs, active });
}

export function activate(id: number) {
  const s = get();
  const v = view();
  if (s.project == null || !v || v.active === id || !v.tabs.some((t) => t.id === id)) return;
  setView(s.project, { ...v, active: id });
}

/** Asked before a tab closes: false keeps it (unsaved edits the person kept). */
type CloseGuard = () => Promise<boolean>;
const guards = new Map<number, CloseGuard>();

/** A tab's view says what must happen before it closes (file tabs: unsaved edits). */
export function guardClose(tab: number, guard: CloseGuard): () => void {
  guards.set(tab, guard);
  return () => {
    if (guards.get(tab) === guard) guards.delete(tab);
  };
}

/** Whether tab `id` may go now, asking its guard (unsaved edits) if it has one. */
export async function mayClose(id: number): Promise<boolean> {
  const guard = guards.get(id);
  return !guard || (await guard());
}

/** Close a tab, unless it stays (the chat, a pinned tab) or its guard says no. */
export async function closeTab(id: number, opts: { force?: boolean } = {}): Promise<boolean> {
  const project = get().project;
  let v = view();
  const tab = v?.tabs.find((t) => t.id === id);
  if (project == null || !v || !tab || (fixed(tab) && !opts.force) || tab.kind.kind === "chat") return false;
  const guard = guards.get(id);
  if (guard && !(await guard())) return false;
  v = view(project)!;
  const at = v.tabs.findIndex((t) => t.id === id);
  if (at < 0) return false;
  if (tab.kind.kind === "terminal") disposeTerminal(terminalId(project, tab.kind.cwd));
  guards.delete(id);
  const tabs = v.tabs.filter((t) => t.id !== id);
  // The one before it shows, as the old strip did.
  const active = v.active === id ? tabs[Math.max(0, at - 1)].id : v.active;
  setView(project, { ...v, tabs, active });
  return true;
}

export async function closeActive() {
  const tab = activeTab();
  if (tab) await closeTab(tab.id);
}

/** Close every tab but `id` (and those that stay put), and show it. */
export async function closeOthers(id: number) {
  for (const tab of [...(view()?.tabs ?? [])].reverse()) {
    if (tab.id !== id && !fixed(tab)) await closeTab(tab.id);
  }
  activate(id);
}

/** Pin or unpin: pinning joins the end of the fixed run, unpinning leads the rest. */
export function togglePin(id: number) {
  const project = get().project;
  const v = view();
  if (project == null || !v) return;
  const at = v.tabs.findIndex((t) => t.id === id);
  if (at < 0 || v.tabs[at].kind.kind === "chat") return;
  const tabs = [...v.tabs];
  const [tab] = tabs.splice(at, 1);
  const moved = { ...tab, pinned: !tab.pinned };
  tabs.splice(tabs.filter(fixed).length, 0, moved);
  setView(project, { ...v, tabs });
}

/** Pin `path`'s tab, opening it first if need be, or unpin it. */
export function togglePinFile(path: Path) {
  const kind: TabKind = { kind: "file", path };
  const id = openTab(kind, { show: false });
  if (id != null) togglePin(id);
}

export const filePinned = (path: Path) => !!view()?.tabs.some((t) => t.pinned && t.kind.kind === "file" && t.kind.path === path);

/** Move a tab to `to` in the strip, staying in its run (pinned or not). */
export function moveTab(id: number, to: number) {
  const project = get().project;
  const v = view();
  if (project == null || !v) return;
  const at = v.tabs.findIndex((t) => t.id === id);
  if (at < 0 || v.tabs[at].kind.kind === "chat") return;
  const tabs = [...v.tabs];
  const [tab] = tabs.splice(at, 1);
  const pinnedRun = tabs.filter(fixed).length;
  const lo = fixed(tab) ? 1 : pinnedRun;
  const hi = fixed(tab) ? pinnedRun : tabs.length;
  tabs.splice(Math.max(lo, Math.min(hi, to)), 0, tab);
  setView(project, { ...v, tabs });
}

export function cycle(step: number) {
  const project = get().project;
  const v = view();
  if (project == null || !v || v.tabs.length < 2) return;
  const at = v.tabs.findIndex((t) => t.id === v.active);
  const next = v.tabs[(((at + step) % v.tabs.length) + v.tabs.length) % v.tabs.length];
  setView(project, { ...v, active: next.id });
}

/** A terminal's session id: one shell per project folder. */
export const terminalId = (project: ProjectId, cwd: Path) => `${project}:${cwd}`;

/** The Files page's tree: which folders are open. */
export function setExpanded(expanded: Path[]) {
  const project = get().project;
  const v = view();
  if (project == null || !v) return;
  update({ views: { ...get().views, [project]: { ...v, expanded } } });
}

// ── Panels ──────────────────────────────────────────────────────────────────

export const toggleThreads = () => update({ threadsOpen: !get().threadsOpen });
export const toggleSide = () => update({ sideOpen: !get().sideOpen });
/** Picking the page already showing folds the panel away. */
export function showSide(side: Side) {
  const s = get();
  update({ sideOpen: !(s.sideOpen && s.side === side), side });
}
/** Bring a page up, leaving it be when it's already showing. */
export const openSide = (side: Side) => update({ sideOpen: true, side });
export const setWidths = (widths: [number, number]) => update({ widths });
export const toggleDashboard = () => update({ dashboard: !get().dashboard });
export const closeDashboard = () => get().dashboard && update({ dashboard: false });

// ── Back and forward ────────────────────────────────────────────────────────

async function goTo(to: Place) {
  const s = get();
  if (s.project !== to.project) await selectProject(to.project, { thread: to.thread ?? undefined, history: false });
  else if (to.thread != null && view()?.thread !== to.thread) selectThread(to.thread, { history: false });
  openTab(to.tab);
}

export async function goBack() {
  const { back, forward } = get();
  const to = back[back.length - 1];
  const here = place();
  if (!to) return;
  update({ back: back.slice(0, -1), forward: here ? [...forward, here] : forward });
  await goTo(to);
}

export async function goForward() {
  const { back, forward } = get();
  const to = forward[forward.length - 1];
  const here = place();
  if (!to) return;
  update({ forward: forward.slice(0, -1), back: here ? [...back, here] : back });
  await goTo(to);
}

// ── Kept for the next launch ────────────────────────────────────────────────

/** Projects whose saved tabs are back: until then theirs aren't noted, or the chat alone would replace what was saved. */
const restored = new Set<ProjectId>();
/** What was last noted for each, so only a change is sent. */
const noted = new Map<ProjectId, string>();

/** Note a project's tabs in settings as they change. Sent at once, not after a
 *  pause that a quit could cut short: the backend writes them soon, and as it quits. */
function noteTabs(project: ProjectId) {
  if (isDetached || !restored.has(project)) return;
  const p = projectsStore.get().find((p) => p.id === project);
  const v = get().views[project];
  if (!p || !v) return;
  const tabs = savedTabs(v.tabs);
  const key = JSON.stringify([p.key, tabs]);
  if (noted.get(project) === key) return;
  noted.set(project, key);
  ipc.setProjectTabs(p.key, tabs).catch(() => noted.delete(project));
}

/** Open the tabs a project had last time, in their order, on the chat. */
async function restoreTabs(project: ProjectId) {
  try {
    await bringBackTabs(project);
  } finally {
    restored.add(project);
    noteTabs(project);
  }
}

async function bringBackTabs(project: ProjectId) {
  const p = projectsStore.get().find((p) => p.id === project);
  const saved = p && settingsStore.get()?.project_tabs?.[p.key];
  if (!saved?.tabs.length) return;
  const kinds = saved.tabs.map((t) => ({ kind: fromSaved(t.kind), pinned: !!t.pinned }));
  // Those whose files are gone are left out.
  const paths = kinds.map(({ kind }) => (kind.kind === "file" || kind.kind === "git_diff" ? kind.path : kind.kind === "terminal" ? kind.cwd : kind.kind === "commits" ? kind.root : null));
  const there = await Promise.all(paths.map((path) => (path ? ipc.listDir(parentOf(path)).then((entries) => entries.some((e) => e.path === path)).catch(() => false) : true)));
  const v = get().views[project];
  if (!v) return;
  const chat = v.tabs.find((t) => t.kind.kind === "chat")!;
  const tabs: Tab[] = [];
  kinds.forEach(({ kind, pinned }, i) => {
    if (kind.kind === "chat") tabs.push(chat);
    else if (there[i] && !tabs.some((t) => tabKey(t.kind) === tabKey(kind))) tabs.push(newTab(kind, pinned));
  });
  if (!tabs.includes(chat)) tabs.unshift(chat);
  // Whatever opened meanwhile stays, after them.
  for (const t of v.tabs) if (!tabs.some((k) => tabKey(k.kind) === tabKey(t.kind))) tabs.push(t);
  // Where each was saved, as saved_tabs.rs sorted them.
  setView(project, { ...get().views[project], tabs });
}

const parentOf = (path: Path) => path.replace(/\/[^/]*\/?$/, "") || "/";

// ── The window ──────────────────────────────────────────────────────────────

/** What this window is for, from its URL (`?window=main|detached`). */
export const params = new URLSearchParams(location.search);
export const isDetached = params.get("window") === "detached";

/** The window's title names its project, for the Window menu and Mission Control. */
function setTitle() {
  const p = currentProject();
  getCurrentWindow()
    .setTitle(p ? `${p.name} — Chat` : "Chat")
    .catch(() => {});
}

// ── The composer, through the chat's bus (src/chat/bus.ts) when it's there ─

interface Bus {
  focus(thread: ThreadId): void;
  type(thread: ThreadId, text: string): void;
  has(thread: ThreadId): boolean;
}
const busModule = import.meta.glob<{ composerBus: Bus }>("../chat/bus.ts", { eager: true });
const bus: Bus | null = Object.values(busModule)[0]?.composerBus ?? null;

export const focusComposer = (thread = currentThread()) => thread != null && bus?.focus(thread);
export const typeInComposer = (text: string, thread = currentThread()) => thread != null && bus?.type(thread, text);
