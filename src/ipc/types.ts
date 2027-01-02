// What the backend sends and takes, mirroring the Rust serde forms exactly.
// Core's own types (blocks, settings, tasks) are mostly externally tagged
// enums: a unit variant is its name as a string ("Idle"), a variant with data
// is an object with one key ({ Text: "…" }). Rust's snake_case renames are
// noted where they apply. Tuples are arrays.

/** A project's identity while the app runs (not saved). */
export type ProjectId = number;
/** A thread's identity while the app runs. */
export type ThreadId = number;
/** A thread's saved id: what links, agents and other threads name it by. */
export type Row = number;
/** Milliseconds since the Unix epoch. */
export type Ms = number;
export type Path = string;

// ── Agents ──────────────────────────────────────────────────────────────────

export type ThreadState = "Idle" | "Running" | "Waiting" | "Done" | "Failed";
export const isBusy = (state: ThreadState) => state === "Running" || state === "Waiting";

/** What a session setting is for, so the composer knows where to show it. */
export type SettingRole = "mode" | "model" | "effort" | "other";

export interface Choice {
  id: string;
  name: string;
  detail: string | null;
}

/** A session setting: model, reasoning effort, permission mode… */
export interface Setting {
  id: string;
  name: string;
  role: SettingRole;
  current: string;
  choices: Choice[];
}

export type ToolKind = "Read" | "Edit" | "Delete" | "Move" | "Search" | "Execute" | "Think" | "Fetch" | "Other";
export type ToolStatus = "Pending" | "Running" | "Done" | "Failed";
export type Step = "Todo" | "Doing" | "Done";

/** A file as a tool call left it; `old` is null for a new file. */
export interface FileDiff {
  path: Path;
  old: string | null;
  new: string;
}

export interface ToolCall {
  id: string;
  title: string;
  kind: ToolKind;
  status: ToolStatus;
  diffs: FileDiff[];
  output: string;
  locations: Path[];
  /** The subagent the call started, with its own transcript. */
  subagent?: Subagent;
}

export interface Subagent {
  kind: string | null;
  prompt: string | null;
  blocks: Block[];
}

export interface PermissionAnswer {
  id: string;
  name: string;
  allow: boolean;
}

export interface Permission {
  id: number;
  title: string;
  answers: PermissionAnswer[];
  /** The answer given, by name ("Dismissed" when dismissed); null while waiting. */
  chosen: string | null;
  /** The tool call it's about, by id. */
  tool: string;
}

export interface Pick {
  value: string;
  label: string;
  description: string | null;
}

export type QuestionKind =
  | { Single: Pick[] }
  | { Multi: Pick[] }
  | "Text"
  | "Yes"
  | { Number: { integer: boolean } };

export interface Question {
  field: string;
  title: string | null;
  prompt: string | null;
  kind: QuestionKind;
  required: boolean;
}

/** Answered: each question's label and the answer as shown. */
export type AskOutcome = { Answered: [string, string][] } | "Skipped" | "Dismissed";

export interface Ask {
  id: number;
  message: string;
  questions: Question[];
  /** What's picked so far, by field. */
  picks: Record<string, string[]>;
  outcome: AskOutcome | null;
}

/** Who sent a message: the person, Chat itself, or another thread's agent. */
export type Sender = "Person" | "Chat" | { Thread: { id: Row; title: string } };

export interface Message {
  text: string;
  at: Ms | null;
  from: Sender;
}

export type Block =
  | { User: Message }
  | { Text: string }
  | { Thought: string }
  | { Tool: ToolCall }
  | { Permission: Permission }
  | { Ask: Ask }
  | { Notice: string }
  | { SignIn: { agent: string; command: string | null } }
  | { TurnEnded: { at: Ms; worked_ms: number } }
  | { Handoff: { from: string; to: string; at: Ms; brief: string } };

/** Ways to go on from a failed turn (snake_case). */
export type Retry = "continue" | "resend";
/** How an agent used a file (snake_case). */
export type Touch = "read" | "edited" | "created";

// ── Hand-offs ───────────────────────────────────────────────────────────────

export type TaskStatus = "running" | "waiting" | "completed" | "failed" | "cancelled" | "stopped" | "paused";
export type Delivery = "owed" | "delivered" | "dropped";
export type TaskRole = "implementation" | "research" | "review" | "design" | "test" | "general";

export interface Task {
  id: number;
  parent: Row;
  child: Row;
  prompt: string;
  role: TaskRole;
  status: TaskStatus;
  result: string | null;
  delivery: Delivery;
  created_at: Ms;
  ended_at: Ms | null;
}

// ── Views (src-tauri/src/view.rs) ───────────────────────────────────────────

/** A project's colour: hue in degrees, saturation, and lightness above the
 *  theme's base (0.40 light, 0.62 dark). */
export interface Hue {
  h: number;
  s: number;
  l: number;
}

export interface ProjectView {
  id: ProjectId;
  /** What its threads and picks are filed under; empty for chats. */
  key: string;
  name: string;
  /** null for chats. */
  path: Path | null;
  folders: Path[];
  icon: Path | null;
  /** What's drawn for the icon (a PNG made from an .ico, say). */
  icon_drawn: Path | null;
  hue: Hue | null;
  stale: boolean;
  folded: boolean;
  unread: boolean;
  /** How many threads are unread, for the rail's badge. */
  unread_count: number;
  running: boolean;
  waiting: boolean;
  last_active: Ms | null;
}

/** A thread as the list shows it. Lists come in display order. */
export interface ThreadSummary {
  id: ThreadId;
  row: Row | null;
  project: ProjectId;
  title: string;
  state: ThreadState;
  unread: boolean;
  agent: number;
  agent_name: string;
  /** What its last turn ran on, as people say it, once one has told. */
  model: string | null;
  blank: boolean;
  parent: Row | null;
  root: Row | null;
  /** A hand-off's child, left out of the list. */
  hidden: boolean;
  created_at: Ms | null;
  active_at: Ms | null;
  turn_began: Ms | null;
  children_running: number;
  queued: number;
  interrupted: boolean;
}

export interface QueuedView {
  shown: string;
  from: Sender;
}

export interface ChangeSummary {
  path: Path;
  created: boolean;
  adds: number;
  dels: number;
}

export interface ThreadMeta {
  id: ThreadId;
  row: Row | null;
  project: ProjectId;
  title: string;
  state: ThreadState;
  unread: boolean;
  agent: number;
  agent_name: string;
  /** A session is running or starting. */
  live: boolean;
  /** The session has opened and takes prompts. */
  ready: boolean;
  supports_steering: boolean;
  settings: Setting[];
  plan: [Step, string][];
  /** Context window use: used, size. */
  usage: [number, number] | null;
  /** Amount and currency. */
  cost: [number, string] | null;
  /** Slash commands: name and description. */
  commands: [string, string][];
  problem: string | null;
  queued: QueuedView[];
  /** Worktree by project folder. */
  worktrees: Record<Path, Path>;
  retries: Retry[];
  interrupted: boolean;
  awaiting_user: boolean;
  /** Saved blocks not read in yet. */
  unloaded: boolean;
  parent: Row | null;
  root: Row | null;
  hidden: boolean;
  turn_began: Ms | null;
  created_at: Ms | null;
  active_at: Ms | null;
  files: [Path, Touch][];
  changes: ChangeSummary[];
  /** Hand-offs this thread started. */
  tasks: Task[];
  /** The hand-off this thread does, when it's a child. */
  task: Task | null;
}

export interface BlockAt {
  index: number;
  block: Block;
}

/** What changed in a thread: blocks past `len` are gone, those listed replaced.
 *  A patch with `seq` at or below the snapshot's is already in it. */
export interface ThreadPatch {
  id: ThreadId;
  seq: number;
  meta: ThreadMeta | null;
  blocks: BlockAt[];
  len: number;
}

export interface ThreadSnapshot {
  seq: number;
  meta: ThreadMeta;
  blocks: Block[];
}

export interface ThreadList {
  project: ProjectId;
  threads: ThreadSummary[];
}

export interface WorkingEntry {
  project: ProjectId;
  project_name: string;
  thread: ThreadId;
  title: string;
  waiting: boolean;
  since: Ms | null;
}

export type LimitStatus = "allowed" | "warning" | "rejected";

export interface LimitView {
  /** Claude's names: five_hour, seven_day, seven_day_opus, … */
  window: string;
  status: LimitStatus;
  /** Percent of the window used, when told. */
  used: number | null;
  /** Unix seconds. */
  resets_at: number | null;
  short_name: string;
  long_name: string;
}

export interface AgentLimits {
  agent: number;
  agent_name: string;
  limits: LimitView[];
}

// ── Settings (chat-core settings.rs) ────────────────────────────────────────

export interface AgentSpec {
  name: string;
  command: string;
  args: string[];
}

export interface ProjectEntry {
  path: Path;
  name?: string;
  folders?: Path[];
  key?: string;
  icon?: Path;
}

export interface ServerSpec {
  name: string;
  command: string;
  args: string[];
  languages: string[];
  roots: string[];
  options?: unknown;
  disabled?: boolean;
}

/** Setting choices as (id, value). */
export type Picks = [string, string][];

export type SavedTabKind =
  | "chat"
  | { file: Path }
  | { git_diff: [Path, boolean] }
  | { terminal: Path }
  | { commits: Path };

export interface SavedTab {
  kind: SavedTabKind;
  pinned?: boolean;
}

export interface SavedTabs {
  tabs: SavedTab[];
}

export interface LastOpen {
  project: string;
  thread?: Row;
}

export interface Settings {
  projects: ProjectEntry[];
  agents: AgentSpec[];
  /** The agent new threads start with where none was picked. */
  agent: number;
  ui_font: string | null;
  mono_font: string | null;
  ui_font_size: number | null;
  mono_font_size: number | null;
  ui_font_weight: number | null;
  mono_font_weight: number | null;
  editor_font: string | null;
  editor_font_size: number | null;
  terminal_font: string | null;
  terminal_font_size: number | null;
  follow_up_mode: "queue" | "steer";
  activity: "hidden" | "summary" | "visible";
  /** null means on. */
  scrubber: boolean | null;
  thread_sort: "last_active" | "created";
  /** null means on. */
  notifications: boolean | null;
  tab_width: number | null;
  indent_guides: boolean | null;
  word_wrap: boolean;
  save_mode: "focus_change" | "after_delay" | "manual";
  save_delay_ms: number | null;
  commit_box_height: number | null;
  missions: boolean | null;
  confetti: "button" | "window" | "off";
  image_diff_stacked: boolean;
  settings_folded?: boolean;
  language_servers?: ServerSpec[];
  /** By project key, then agent name. */
  project_picks?: Record<string, Record<string, Picks>>;
  project_agents?: Record<string, string>;
  base_picks?: Record<string, Picks>;
  last_open?: LastOpen;
  project_tabs?: Record<string, SavedTabs>;
}

// ── Commands' own shapes (src-tauri/src/commands.rs) ────────────────────────

export interface ThreadPlace {
  project: ProjectId;
  thread: ThreadId;
}

/** Opened with the app (a file goes to a window of its own), or a file for a tab here (settings.json). */
export type Opened = { kind: "project"; project: ProjectId } | { kind: "file"; path: Path } | { kind: "tab"; path: Path };

/** What a window of its own holds in a tab (popouts.rs). */
export type PopTab = { kind: "file"; path: Path } | { kind: "thread"; thread: ThreadId };

export interface Bootstrap {
  settings: Settings;
  projects: ProjectView[];
  limits: AgentLimits[];
  working: WorkingEntry[];
  place: ThreadPlace | null;
  opened: Opened[];
  /** Agents are offered Chat's tools. */
  tools: boolean;
  version: string;
  commit: string;
}

/** A composer chip: stands at a U+FFFC in the draft's text. */
export interface Chip {
  label: string;
  /** What the agent gets in its place: a path (`@src/a.rs`) or a snippet. */
  sent: string;
  /** The one-line reference the transcript's chip keeps. */
  reference: string;
  /** The chip's icon. */
  icon: string;
  /** A picture to show on hover. */
  image: Path | null;
}

export interface Draft {
  text: string;
  chips: Chip[];
}

export const OBJ = "\uFFFC";

export interface Found {
  thread: ThreadId;
  snippets: { text: string; marks: [number, number][]; block: number; nth: number }[];
  more: number;
}

/** A project at a glance, for its card on the rail. */
export interface ProjectGlance {
  /** Turns started each of the last 14 days, oldest first, today last. */
  days: number[];
  /** The latest few across its folders, newest first. */
  commits: { sha: string; subject: string; /** Seconds since the epoch. */ time: number }[];
}

export interface IconSuggestion {
  path: Path;
  kind: string;
}

export interface Editor {
  name: string;
  app: Path;
  icon: Path | null;
  folders: boolean;
}

export interface Editors {
  list: Editor[];
  finder: Path | null;
}

// ── Files (src-tauri/src/files.rs) ──────────────────────────────────────────

export interface Entry {
  name: string;
  path: Path;
  dir: boolean;
  ignored: boolean;
}

export type FileRead =
  | { kind: "text"; text: string; size: number }
  | { kind: "too_large"; size: number }
  | { kind: "binary"; size: number }
  | { kind: "missing"; error: string };

export interface FileChanged {
  path: Path;
  change: "modified" | "removed";
}

/** A `{ Ok } | { Err }` from a command returning a list of Results. */
export type Outcome<T> = { Ok: T } | { Err: string };

// ── Events ──────────────────────────────────────────────────────────────────

export type MenuAction =
  | "preferences"
  | "new_thread"
  | "new_window"
  | "add_project"
  | "open_terminal"
  | "open_browser"
  | "save"
  | "close_tab"
  | "show_context"
  | "show_changes"
  | "show_files"
  | "toggle_threads"
  | "toggle_side"
  | "word_wrap"
  | "next_tab"
  | "previous_tab";

export interface Events {
  projects: ProjectView[];
  settings: Settings;
  limits: AgentLimits[];
  working: WorkingEntry[];
  notify_clicked: ThreadPlace;
  menu: { action: MenuAction };
  open_paths: Opened[];
  file_changed: FileChanged;
  popout_add: PopTab;
  popout_take: PopTab;
  popout_attach: PopTab;
  popouts: PopTab[];
  popout_open: MainAsk;
}

/** What a window of its own asks the main window to open (src/app/actions.ts). */
export type MainAsk =
  | { do: "file"; path: Path; lines: [number, number] | null }
  | { do: "diff"; thread: ThreadId; path: Path }
  | { do: "subagent"; thread: ThreadId; tool: string }
  | { do: "thread"; row: Row }
  | { do: "child"; row: Row }
  | { do: "canvas"; folder: string }
  | { do: "changes" };
