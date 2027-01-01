import { openPreferences } from "../prefs";
import { openBrowser } from "../browser";
// Every command the app's keys, the menu bar, tooltips and the ⌘ K
// launcher reach, in one place: main.rs's key bindings and the menu's
// actions. A binding is spelled as ui/keys.ts spells it (`secondary-shift-]`,
// ⌘ on a Mac and Ctrl elsewhere); the first is the one tooltips show.
//
// Views that own a command's meaning while they show (the editor's Find, the
// chat's Add to Chat) `provide` a handler; the last provided wins (one with
// nothing to do leaves it to the one before) and goes away with its view. A
// command with nothing to do lets its key through.
import { ipc, settingsStore, type MenuAction } from "../ipc";
import { pickedSymbol } from "../editor";
import { notice } from "../lsp";
import { isMac } from "../ui";
import * as ws from "./workspace";
import { chrome, setChrome } from "./chrome-state";
import { goBack, goForward } from "./navigation";
import { openProjectSearch } from "../search";
import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import { threadFind } from "../chat";
import { newThreadWindow } from "./popouts";

export interface Command {
  id: string;
  title: string;
  /** Bindings, the shown one first. */
  keys?: string[];
  /** Other bindings on the Mac, or elsewhere, when they differ. */
  macKeys?: string[];
  otherKeys?: string[];
  /** The menu bar item that runs it (src-tauri/src/menu.rs). */
  menu?: MenuAction;
  /** What it does when nothing provides; false lets the key through. */
  run?: () => void | boolean | Promise<unknown>;
}

const providers = new Map<string, Array<() => void | boolean>>();

/** A view's own meaning for `id` while it's mounted; returns the unregister. */
export function provide(id: string, handler: () => void | boolean): () => void {
  const list = providers.get(id) ?? [];
  providers.set(id, [...list, handler]);
  return () => providers.set(id, (providers.get(id) ?? []).filter((h) => h !== handler));
}

/** Search the project, seeded with what's selected when it's one line. */
function searchProject() {
  const project = ws.store.get().project;
  if (project == null) return false;
  openProjectSearch(project, getSelection()?.toString() || null);
  ws.openTab({ kind: "search" });
}

/** ⌘ F, as find.rs: the editor's own find in a file's tab, else the
 *  thread's. Terminals and focused editors take the key themselves before
 *  it gets here. */
function find(): boolean {
  const el = document.querySelector<HTMLElement>('.pane[data-kind="file"]:not([hidden]) .cm-editor');
  const editor = el && EditorView.findFromDOM(el);
  if (editor) {
    editor.focus();
    openSearchPanel(editor);
    return true;
  }
  return findInThread();
}

/** The thread's find bar (the launcher's Find in Thread), bringing the chat tab forward. */
function findInThread(): boolean {
  const thread = ws.currentThread();
  if (ws.isDetached || thread == null) return false;
  ws.closeDashboard();
  const fresh = ws.activeTab()?.kind.kind !== "chat";
  const chat = ws.view()?.tabs.find((t) => t.kind.kind === "chat");
  if (chat) ws.activate(chat.id);
  return threadFind(thread, "open", fresh);
}

/** ⌘ G, ⌘ ⇧ G: through the thread's matches while its find bar is open, whichever tab shows. */
function stepFind(ask: "next" | "previous"): boolean {
  const thread = ws.currentThread();
  if (ws.isDetached || thread == null) return false;
  return threadFind(thread, ask);
}

function lookPicked(kind: "definition" | "references") {
  if (pickedSymbol.current) pickedSymbol.current.look(kind);
  else notice("Click a symbol first");
}

const saveActiveTab = () => {
  const tab = ws.activeTab();
  return tab ? run(`save:${tab.id}`) : false;
};

export const COMMANDS: Command[] = [
  { id: "toggle_threads", title: "Toggle threads", keys: ["secondary-b"], menu: "toggle_threads", run: ws.toggleThreads },
  { id: "toggle_side", title: "Toggle side panel", keys: ["secondary-alt-b"], menu: "toggle_side", run: ws.toggleSide },
  { id: "new_thread", title: "New thread", keys: ["secondary-n"], menu: "new_thread", run: ws.newThread },
  { id: "new_window", title: "New window", keys: ["secondary-shift-n"], menu: "new_window", run: () => void newThreadWindow() },
  { id: "add_project", title: "Add project", keys: ["secondary-o"], menu: "add_project", run: () => chrome.set({ ...chrome.get(), newProject: !chrome.get().newProject }) },
  { id: "close_tab", title: "Close tab", keys: ["secondary-w"], menu: "close_tab", run: ws.closeActive },
  { id: "save", title: "Save", keys: ["secondary-s"], menu: "save", run: saveActiveTab },
  { id: "next_tab", title: "Next tab", keys: ["secondary-shift-]", "ctrl-tab"], menu: "next_tab", run: () => ws.cycle(1) },
  { id: "previous_tab", title: "Previous tab", keys: ["secondary-shift-[", "ctrl-shift-tab"], menu: "previous_tab", run: () => ws.cycle(-1) },
  { id: "show_context", title: "Context", keys: ["secondary-1"], menu: "show_context", run: () => ws.showSide("context") },
  { id: "show_changes", title: "Changes", keys: ["secondary-2"], menu: "show_changes", run: () => ws.showSide("changes") },
  { id: "show_files", title: "Files", keys: ["secondary-3"], menu: "show_files", run: () => ws.showSide("files") },
  { id: "open_terminal", title: "Terminal", keys: ["ctrl-`", "secondary-shift-t"], menu: "open_terminal", run: () => chrome.set({ ...chrome.get(), terminalAsk: Date.now() }) },
  { id: "open_browser", title: "Browser", keys: ["secondary-shift-b"], menu: "open_browser", run: () => void openBrowser() },
  { id: "preferences", title: "Settings", keys: ["secondary-,"], menu: "preferences", run: () => void openPreferences() },
  // The menu bar's item flips the setting itself (menu.rs), so it isn't tied to this one.
  { id: "word_wrap", title: "Word wrap", run: () => void ipc.updateSettings({ word_wrap: !settingsStore.get()?.word_wrap }).catch(() => {}) },
  { id: "add_to_chat", title: "Add to chat", keys: ["secondary-l"] },
  // A file's tab looks up the symbol at its caret; elsewhere, the one last clicked in a diff.
  { id: "go_to_definition", title: "Go to definition", keys: ["f12"], run: () => lookPicked("definition") },
  { id: "find_references", title: "Find references", keys: ["shift-f12"], run: () => lookPicked("references") },
  { id: "go_back", title: "Go back", keys: ["ctrl--"], run: goBack },
  { id: "go_forward", title: "Go forward", keys: ["ctrl-shift--"], run: goForward },
  { id: "find", title: "Find", keys: ["secondary-f"], run: find },
  { id: "find_in_thread", title: "Find in Thread", run: findInThread },
  { id: "find_next", title: "Find next", keys: ["secondary-g"], run: () => stepFind("next") },
  { id: "find_previous", title: "Find previous", keys: ["secondary-shift-g"], run: () => stepFind("previous") },
  { id: "find_in_files", title: "Go to file", keys: ["secondary-shift-o"], run: () => {
    if (!(ws.store.get().sideOpen && ws.store.get().side === "files")) ws.showSide("files");
    setChrome({ findFile: chrome.get().findFile + 1 });
  } },
  { id: "search_project", title: "Search the project", keys: ["secondary-shift-f"], run: searchProject },
  { id: "launcher", title: "Launcher", keys: ["secondary-k"], run: () => setChrome({ launcher: chrome.get().launcher ? null : { prefix: "", key: Date.now() } }) },
  { id: "go_to_symbol", title: "Go to symbol", keys: ["secondary-t"], run: () => setChrome({ launcher: { prefix: "#", key: Date.now() } }) },
  { id: "go_to_symbol_in_file", title: "Go to symbol in file", keys: ["secondary-r"], run: () => setChrome({ launcher: { prefix: "@", key: Date.now() } }) },
  { id: "toggle_dashboard", title: "Usage dashboard", run: ws.toggleDashboard },
  // On the Mac the menu bar's Quit Chat owns ⌘ Q.
  { id: "quit", title: "Quit", otherKeys: ["secondary-q"], run: () => void ipc.quitApp().catch(() => {}) },
];

const byId = new Map(COMMANDS.map((c) => [c.id, c]));

export const command = (id: string) => byId.get(id);

/** A command's bindings on this system. */
export function bindings(id: string): string[] {
  const c = byId.get(id);
  if (!c) return [];
  return [...(c.keys ?? []), ...((isMac ? c.macKeys : c.otherKeys) ?? [])];
}

/** The binding a tooltip shows for `id`. */
export const keysFor = (id: string): string | undefined => bindings(id)[0];

/** Run a command by id (or a provided-only one, such as `save:<tab>`); says whether anything ran. */
export function run(id: string): boolean {
  // The last provided first; one with nothing to do (false) leaves it to the one before.
  const provided = providers.get(id) ?? [];
  for (let i = provided.length - 1; i >= 0; i--) if (provided[i]() !== false) return true;
  if (provided.length) return false;
  const c = byId.get(id);
  if (!c?.run) return false;
  const result = c.run();
  if (result instanceof Promise) result.catch((e) => console.error(id, e));
  return result !== false;
}

// A combo bound both in the menu bar and here must act once. On the Mac the
// interface is a child webview, which wry keeps out of key equivalents
// (WryWebView's performKeyEquivalent says no), so the menu takes those combos
// and the page never hears them; a window whose page hears them first
// (Settings) cancels the menu's by handling it. Should both ever arrive, the
// second, from the other side, is dropped.
let last = { id: "", from: "", at: 0 };
const TWICE = 250;

/** Run a command for a key press or a menu pick; says whether anything ran. */
export function runFrom(from: "key" | "menu", id: string): boolean {
  const now = performance.now();
  if (last.id === id && last.from !== from && now - last.at < TWICE) return true;
  const ran = run(id);
  if (ran) last = { id, from, at: now };
  return ran;
}

/** The menu bar's item, as the backend's `menu` event names it. */
export function runMenu(action: MenuAction) {
  const c = COMMANDS.find((c) => c.menu === action);
  if (c) runFrom("menu", c.id);
}

// ── Keys ────────────────────────────────────────────────────────────────────

const SYMBOLS: Record<string, string> = {
  "]": "BracketRight",
  "[": "BracketLeft",
  "`": "Backquote",
  "-": "Minus",
  "=": "Equal",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  ";": "Semicolon",
  "'": "Quote",
  "\\": "Backslash",
};
const NAMED: Record<string, string> = {
  tab: "Tab",
  enter: "Enter",
  escape: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  space: "Space",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
};

/** The physical key a binding's key names, so ⇧ ] is still `]` whatever it types. */
function codeOf(key: string): string {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (/^f[0-9]{1,2}$/.test(key)) return key.toUpperCase();
  return SYMBOLS[key] ?? NAMED[key] ?? key;
}

/** Whether `event` is the binding `spec` (one stroke). */
export function matches(event: KeyboardEvent, spec: string): boolean {
  let mods: string;
  let key: string;
  if (spec.endsWith("--")) {
    mods = spec.slice(0, -2);
    key = "-";
  } else {
    const at = spec.lastIndexOf("-");
    mods = at < 0 ? "" : spec.slice(0, at);
    key = at < 0 ? spec : spec.slice(at + 1);
  }
  const want = { meta: false, ctrl: false, alt: false, shift: false };
  for (const m of mods.split("-").filter(Boolean)) {
    if (m === "secondary") want[isMac ? "meta" : "ctrl"] = true;
    else if (m === "cmd") want.meta = true;
    else if (m === "ctrl") want.ctrl = true;
    else if (m === "alt") want.alt = true;
    else if (m === "shift") want.shift = true;
  }
  return (
    event.metaKey === want.meta &&
    event.ctrlKey === want.ctrl &&
    event.altKey === want.alt &&
    event.shiftKey === want.shift &&
    event.code === codeOf(key)
  );
}

/** The command a key press is, if any. */
export function commandFor(event: KeyboardEvent): Command | null {
  for (const c of COMMANDS) {
    if (bindings(c.id).some((spec) => matches(event, spec))) return c;
  }
  return null;
}
