// The workspace's tabs: what each kind holds, how it's named and marked, and
// which kinds are kept for the next launch (settings' project_tabs), as
// workspace.rs's TabKind and saved_tabs.rs had them.
import type { Path, Row, SavedTab, SavedTabKind, SavedTabs } from "../ipc";
import type { IconName } from "../ui";
import { browserGlyph } from "../browser/store";

export type TabKind =
  | { kind: "chat" }
  | { kind: "file"; path: Path }
  /** The current thread's change to a file. */
  | { kind: "diff"; path: Path }
  /** One side of a file's change, from the Git panel: staged (HEAD → index) or not. */
  | { kind: "git_diff"; path: Path; staged: boolean }
  /** A shell, by the folder it started in: one per project folder. */
  | { kind: "terminal"; cwd: Path }
  /** A language server's log, by its name and root. */
  | { kind: "server_log"; name: string; root: Path }
  /** What the last failed Git command in a folder printed. */
  | { kind: "git_output"; root: Path }
  /** A web page, by its id: several can be open at once. */
  | { kind: "browser"; id: number }
  /** A repository's commit graph, by its root; at a commit when `sha` is set (not part of its identity). */
  | { kind: "commits"; root: Path; sha?: string }
  /** One file's change in a commit: the repository's root, the commit, the file's path in it. */
  | { kind: "commit_diff"; root: Path; sha: string; path: Path }
  /** A subagent's transcript, by the id of the current thread's tool call that started it. */
  | { kind: "subagent"; id: string }
  /** A hand-off's child thread, by its saved id, with its own composer. */
  | { kind: "thread"; row: Row }
  /** Text searched for across the project's folders (⌘ ⇧ F): one per project. */
  | { kind: "search" };

export type TabKindName = TabKind["kind"];

export interface Tab {
  id: number;
  kind: TabKind;
  /** Held at the start of the strip beside the chat, and not closed with the rest. */
  pinned: boolean;
}

/** The chat always stays; a pinned tab stays until it's unpinned. */
export const fixed = (tab: Tab) => tab.pinned || tab.kind.kind === "chat";

/** One string per tab kind and its contents: two tabs are the same tab when their keys are. */
export function tabKey(kind: TabKind): string {
  switch (kind.kind) {
    case "chat":
    case "search":
      return kind.kind;
    case "file":
    case "diff":
      return `${kind.kind}:${kind.path}`;
    case "git_diff":
      return `git_diff:${kind.staged ? 1 : 0}:${kind.path}`;
    case "terminal":
      return `terminal:${kind.cwd}`;
    case "server_log":
      return `server_log:${kind.name}:${kind.root}`;
    case "git_output":
    case "commits":
      return `${kind.kind}:${kind.root}`;
    case "browser":
      return `browser:${kind.id}`;
    case "commit_diff":
      return `commit_diff:${kind.root}:${kind.sha}:${kind.path}`;
    case "subagent":
      return `subagent:${kind.id}`;
    case "thread":
      return `thread:${kind.row}`;
  }
}

export const sameTab = (a: TabKind, b: TabKind) => tabKey(a) === tabKey(b);

/** A kind's mark, as chrome.rs's tab_glyph: files take their own by extension (FileIcon). */
export function tabGlyph(kind: TabKind): IconName {
  switch (kind.kind) {
    case "chat":
      return "message";
    case "file":
      return "file-code";
    case "diff":
    case "git_diff":
    case "commit_diff":
      return "file-diff";
    case "terminal":
      return "terminal";
    case "server_log":
      return "zap";
    case "git_output":
      return "branch";
    case "browser":
      return browserGlyph(kind.id);
    case "commits":
      return "graph";
    case "subagent":
    case "thread":
      return "subagent";
    case "search":
      return "search";
  }
}

/** What's kept of `tabs` for the next launch. */
export function savedTabs(tabs: Tab[]): SavedTabs {
  const out: SavedTab[] = [];
  for (const tab of tabs) {
    let kind: SavedTabKind;
    switch (tab.kind.kind) {
      case "chat":
        kind = "chat";
        break;
      case "file":
        kind = { file: tab.kind.path };
        break;
      case "git_diff":
        kind = { git_diff: [tab.kind.path, tab.kind.staged] };
        break;
      case "terminal":
        kind = { terminal: tab.kind.cwd };
        break;
      case "commits":
        kind = { commits: tab.kind.root };
        break;
      default:
        continue;
    }
    out.push(tab.pinned ? { kind, pinned: true } : { kind });
  }
  return { tabs: out };
}

/** A saved tab's kind, to open again. */
export function fromSaved(saved: SavedTabKind): TabKind {
  if (saved === "chat") return { kind: "chat" };
  if ("file" in saved) return { kind: "file", path: saved.file };
  if ("git_diff" in saved) return { kind: "git_diff", path: saved.git_diff[0], staged: saved.git_diff[1] };
  if ("terminal" in saved) return { kind: "terminal", cwd: saved.terminal };
  return { kind: "commits", root: saved.commits };
}

/** The folder's last name: what tells a project's folders apart. */
export function folderName(path: Path): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/** `path` from home, as `~/…`. */
export function tilde(path: Path, home: string | null): string {
  if (home && (path === home || path.startsWith(home + "/"))) return "~" + path.slice(home.length);
  return path;
}

/** `path` inside one of `roots` (the first that holds it), else from home. */
export function relative(path: Path, roots: Path[], home: string | null): string {
  for (const root of roots) {
    if (path.startsWith(root + "/")) return path.slice(root.length + 1);
  }
  return tilde(path, home);
}
