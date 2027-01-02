// One typed wrapper per backend command (src-tauri/src/commands.rs). Tauri
// takes arguments by their Rust names in camelCase.
import { invoke } from "@tauri-apps/api/core";
import type {
  AgentLimits,
  Bootstrap,
  Draft,
  Editors,
  Entry,
  FileRead,
  Found,
  IconSuggestion,
  ProjectGlance,
  MainAsk,
  Outcome,
  Path,
  ProjectId,
  ProjectView,
  Retry,
  Row,
  SavedTabs,
  Settings,
  ThreadId,
  PopTab,
  ThreadPlace,
  ThreadSnapshot,
  ThreadSummary,
  WorkingEntry,
} from "./types";

// ── Startup and places ──────────────────────────────────────────────────────

/** Everything a window needs for its first frame, and where it opens. */
export const bootstrap = () => invoke<Bootstrap>("bootstrap");
export const projects = () => invoke<ProjectView[]>("projects");
/** A project's threads, in the order the list shows them. */
export const threads = (project: ProjectId) => invoke<ThreadSummary[]>("threads", { project });
/** Show a project in this window: says which thread to show (starting one if it has none). */
export const openProject = (project: ProjectId) => invoke<ThreadId>("open_project", { project });
/** A fresh thread at the top of the project, or its untouched one. */
export const newThread = (project: ProjectId) => invoke<ThreadId>("new_thread", { project });
/** This window shows the thread: it's read, and its agent starts. */
export const showThread = (thread: ThreadId) => invoke<void>("show_thread", { thread });
/** Follow a thread: its snapshot now, `thread:{id}` patches after. */
export const watchThread = (thread: ThreadId) => invoke<ThreadSnapshot>("watch_thread", { thread });
export const unwatchThread = (thread: ThreadId) => invoke<void>("unwatch_thread", { thread });
/** Where a `chat://thread/<row>` link goes. */
export const threadPlace = (row: Row) => invoke<ThreadPlace | null>("thread_place", { row });

// ── Turns ───────────────────────────────────────────────────────────────────

/** Send the composer's draft: a new turn, or steered or queued behind the running one. */
export const sendMessage = (thread: ThreadId, draft: Draft) => invoke<void>("send_message", { thread, draft });
export const retryTurn = (thread: ThreadId, how: Retry) => invoke<void>("retry_turn", { thread, how });
export const stopTurn = (thread: ThreadId) => invoke<void>("stop_turn", { thread });
/** Answer a permission request by its answer's id, or dismiss it with null. */
export const answerPermission = (thread: ThreadId, request: number, answer: string | null) =>
  invoke<void>("answer_permission", { thread, request, answer });
export const askPick = (thread: ThreadId, ask: number, field: string, value: string) =>
  invoke<void>("ask_pick", { thread, ask, field, value });
/** Send a question card's answers (`typed`: its text fields by field), or skip it.
 *  Rejects with what's missing. */
export const askReply = (thread: ThreadId, ask: number, typed: Record<string, string>, skip: boolean) =>
  invoke<void>("ask_reply", { thread, ask, typed, skip });
/** Switch the thread's agent; a started thread is handed off. */
export const setAgent = (thread: ThreadId, agent: number) => invoke<void>("set_agent", { thread, agent });
/** Change a session setting (model, effort, mode) live. */
export const setSetting = (thread: ThreadId, setting: string, choice: string) =>
  invoke<void>("set_setting", { thread, setting, choice });
/** The text before the thread's first edit of `path` (null if it made it) and after its last. */
export const changeSides = (thread: ThreadId, path: Path) =>
  invoke<[string | null, string] | null>("change_sides", { thread, path });
export const searchThreads = (project: ProjectId, query: string) => invoke<Found[]>("search_threads", { project, query });

// ── Projects ────────────────────────────────────────────────────────────────

/** Put a project on the rail (or find the one with these folders); says its id. */
export const addProject = (folders: Path[], name?: string) => invoke<ProjectId>("add_project", { folders, name: name ?? null });
/** Open a folder as `chat <folder>` does. */
export const openFolder = (path: Path) => invoke<ProjectId | null>("open_folder", { path });
export const removeProject = (project: ProjectId) => invoke<void>("remove_project", { project });
/** Move a project to rail position `to` (chats stay first, at 0). */
export const moveProject = (project: ProjectId, to: number) => invoke<void>("move_project", { project, to });
export const renameProject = (project: ProjectId, name: string) => invoke<void>("rename_project", { project, name });
export const addFolders = (project: ProjectId, folders: Path[]) => invoke<void>("add_folders", { project, folders });
export const removeFolder = (project: ProjectId, folder: Path) => invoke<void>("remove_folder", { project, folder });
export const setProjectIcon = (project: ProjectId, icon: Path | null) => invoke<void>("set_project_icon", { project, icon });
export const iconSuggestions = (project: ProjectId) => invoke<IconSuggestion[]>("icon_suggestions", { project });
export const projectGlance = (project: ProjectId) => invoke<ProjectGlance>("project_glance", { project });
/** AGENTS.md, CLAUDE.md and the global ones, with where each is from. */
export const instructionFiles = (project: ProjectId) => invoke<[Path, string][]>("instruction_files", { project });

// ── Settings, limits, busy threads ──────────────────────────────────────────

export const getSettings = () => invoke<Settings>("get_settings");
/** Change settings by the keys given; the rail and place are the app's. */
export const updateSettings = (patch: Partial<Settings>) => invoke<void>("update_settings", { patch });
/** Note a project's tabs (by its key) for the next launch. */
export const setProjectTabs = (key: string, tabs: SavedTabs) => invoke<void>("set_project_tabs", { key, tabs });
export const limits = () => invoke<AgentLimits[]>("limits");
export const working = () => invoke<WorkingEntry[]>("working");

// ── Files ───────────────────────────────────────────────────────────────────

/** A folder's entries, folders first; `ignored` when the folder itself is. */
export const listDir = (dir: Path, ignored = false) => invoke<Entry[]>("list_dir", { dir, ignored });
export const readFile = (path: Path) => invoke<FileRead>("read_file", { path });
export const writeFile = (path: Path, text: string) => invoke<void>("write_file", { path, text });
/** Make a file or folder in `dir`; `name` may hold folders. Says where it is. */
export const createPath = (dir: Path, name: string, folder: boolean) => invoke<Path>("create_path", { dir, name, folder });
export const movePath = (path: Path, dir: Path) => invoke<Path>("move_path", { path, dir });
export const renamePath = (path: Path, name: string) => invoke<Path>("rename_path", { path, name });
export const copyInto = (paths: Path[], dir: Path) => invoke<Outcome<Path>[]>("copy_into", { paths, dir });
export const trashPath = (path: Path) => invoke<void>("trash_path", { path });
export const revealPath = (path: Path) => invoke<void>("reveal_path", { path });
/** A Quick Look still of a video or an image the webview can't draw; null when none could be made. */
export const mediaStill = (path: Path) => invoke<Path | null>("media_still", { path });
export const openInDefaultApp = (path: Path) => invoke<void>("open_in_default_app", { path });
export const editors = () => invoke<Editors>("editors");
export const openWith = (app: Path, path: Path) => invoke<void>("open_with", { appPath: app, path });
/** `file_changed` goes out while a file is watched. Counted: unwatch once per watch. */
export const watchFile = (path: Path) => invoke<void>("watch_file", { path });
export const unwatchFile = (path: Path) => invoke<void>("unwatch_file", { path });

// ── Windows ─────────────────────────────────────────────────────────────────

/** Another window like the main one; says its label. */
export const openWindow = () => invoke<string>("open_window");
/** Show a tab in a window of its own: the one holding it, else `into` (a label), else a new one at screen point `at`. Says which. */
export const popoutShow = (tab: PopTab, into?: string | null, at?: [number, number] | null) => invoke<string>("popout_show", { tab, into: into ?? null, at: at ?? null });
/** This window's tabs, for the backend to know who holds what. */
export const popoutTabs = (tabs: PopTab[]) => invoke<void>("popout_tabs", { tabs });
/** Back to the main window, out of this one. */
export const popoutAttach = (tab: PopTab) => invoke<void>("popout_attach", { tab });
/** The main window takes `tab`: whichever window holds it lets go. */
export const popoutRelease = (tab: PopTab) => invoke<boolean>("popout_release", { tab });
/** A new thread nothing shows, in `project` or the main window's. */
export const freshThread = (project?: ProjectId | null) => invoke<ThreadId>("fresh_thread", { project: project ?? null });
export const quitApp = () => invoke<void>("quit_app");
/** Everything windows of their own hold now. */
export const popoutsHeld = () => invoke<PopTab[]>("popouts_held");
/** From a window of its own: open this in the main window, which comes forward. */
export const popoutOpen = (what: MainAsk) => invoke<void>("popout_open", { what });
