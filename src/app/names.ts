// How a tab is named, described and marked, and why it might be out of date,
// as chrome.rs's tab_name, tabs_view's tooltips and stale().
import type { Block, Path, ThreadMeta, ThreadSummary, ToolCall } from "../ipc";
import { splitPath } from "../ui";
import { home } from "./env";
import { searchTabName } from "../search";
import { browserTabName, page } from "../browser/store";
import { folderName, relative, tilde, type TabKind } from "./tabs";

export interface NameContext {
  roots: Path[];
  /** The current project's threads, for a hand-off's title. */
  threads: ThreadSummary[] | null;
  /** The current thread, for subagents and its changes. */
  meta: ThreadMeta | null;
  blocks: Block[] | null;
  /** The project, for the search tab's query. */
  project?: number | null;
}

const short = (sha: string) => sha.slice(0, 7);

/** The tool call that started a subagent, by id, wherever it's nested. */
export function findSubagent(blocks: Block[] | null, id: string): ToolCall | null {
  for (const block of blocks ?? []) {
    if (typeof block !== "object" || !("Tool" in block)) continue;
    const tool = block.Tool;
    if (tool.id === id && tool.subagent) return tool;
    const inner = tool.subagent ? findSubagent(tool.subagent.blocks, id) : null;
    if (inner) return inner;
  }
  return null;
}

function subagent(blocks: Block[] | null, id: string): { title: string; kind: string | null } | null {
  const tool = findSubagent(blocks, id);
  if (!tool) return null;
  const kind = tool.subagent?.kind ?? null;
  const title = tool.title.trim();
  return title ? { title, kind } : { title: kind ?? "Subagent", kind: null };
}

/** A tab's name and what tells it apart from others of its kind. */
export function tabName(kind: TabKind, ctx: NameContext): [name: string, detail: string] {
  const many = ctx.roots.length > 1;
  switch (kind.kind) {
    case "chat":
      return ["Chat", ""];
    case "file":
    case "diff":
    case "git_diff": {
      const [name, dir] = splitPath(relative(kind.path, ctx.roots, home));
      if (kind.kind === "git_diff") {
        const side = kind.staged ? "Staged" : "Unstaged";
        return [name, dir ? `${side} · ${dir}` : side];
      }
      return [name, dir];
    }
    case "terminal":
      return ["Terminal", many ? folderName(kind.cwd) : ""];
    case "server_log":
      return [`${kind.name} logs`, folderName(kind.root)];
    case "git_output":
      return ["Git output", many ? folderName(kind.root) : ""];
    case "browser":
      return browserTabName(kind.id);
    case "commits":
      return ["Commits", many ? folderName(kind.root) : ""];
    case "commit_diff": {
      const [name, dir] = splitPath(kind.path);
      return [name, dir ? `${short(kind.sha)} · ${dir}` : short(kind.sha)];
    }
    case "thread": {
      const t = ctx.threads?.find((t) => t.row === kind.row);
      return t ? [t.title, "Hand-off"] : ["Thread", ""];
    }
    case "search":
      return ctx.project != null ? searchTabName(ctx.project) : ["Search", ""];
    case "subagent": {
      const s = subagent(ctx.blocks, kind.id);
      return s ? [s.title, s.kind ?? ""] : ["Subagent", ""];
    }
  }
}

/** What the tab holds in full, for its tooltip: the label is cut short, this isn't. */
export function tabTip(kind: TabKind, ctx: NameContext): string {
  const full = (p: Path) => tilde(p, home);
  switch (kind.kind) {
    case "chat":
      return ctx.meta?.title || "Chat";
    case "file":
      return full(kind.path);
    case "diff":
      return `This thread's changes · ${full(kind.path)}`;
    case "git_diff":
      return `${kind.staged ? "Staged" : "Unstaged"} changes · ${full(kind.path)}`;
    case "terminal":
      return `Terminal · ${full(kind.cwd)}`;
    case "server_log":
      return `${kind.name} logs · ${full(kind.root)}`;
    case "git_output":
      return `Git output · ${full(kind.root)}`;
    case "commits":
      return `Commits · ${full(kind.root)}`;
    case "commit_diff":
      return `Commit ${short(kind.sha)} · ${full(`${kind.root}/${kind.path}`)}`;
    case "thread":
      return `Hand-off · ${tabName(kind, ctx)[0]}`;
    case "search":
      return "Search the project";
    case "subagent": {
      const [name, k] = tabName(kind, ctx);
      return k ? `${k} subagent · ${name}` : `Subagent · ${name}`;
    }
    case "browser": {
      const url = page(kind.id)?.url ?? "Browser";
      return url === "about:blank" ? "New tab" : url;
    }
  }
}

export interface StaleContext {
  missing: ReadonlySet<Path>;
  meta: ThreadMeta | null;
  /** Whether a git diff's side still has changes; null while unknown. */
  gitCurrent: (path: Path, staged: boolean) => boolean | null;
}

/** Why a tab no longer shows anything current — its file is gone, or the
 *  change it shows was undone or committed — if it doesn't. */
export function staleReason(kind: TabKind, ctx: StaleContext): string | null {
  switch (kind.kind) {
    case "file":
      return ctx.missing.has(kind.path) ? "This file has been deleted. Showing it as it was when opened." : null;
    case "diff":
      if (!ctx.meta) return null;
      return ctx.meta.changes.some((c) => c.path === kind.path) ? null : "This thread hasn't changed this file.";
    case "git_diff": {
      const current = ctx.gitCurrent(kind.path, kind.staged);
      if (current !== false) return null;
      return kind.staged
        ? "Nothing is staged in this file anymore. This diff is out of date."
        : "Nothing is unstaged in this file anymore. This diff is out of date.";
    }
    default:
      return null;
  }
}
