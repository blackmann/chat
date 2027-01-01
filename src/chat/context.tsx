// What a transcript's rows reach for: the app's ways to open things, the
// project paths are shown relative to, and the link handler. Given once by
// the view that draws the transcript (the chat, a child tab, a subagent tab).
import { createContext, useContext, type MouseEvent } from "react";
import type { CanvasInfo, LinkTarget } from "../markdown";
import type { MenuEntries } from "../ui";
import type { Path, ProjectView, Row, ThreadId } from "../ipc";

/** What the app does when something in the chat is clicked. All optional: the dev harness has none. */
export interface ChatActions {
  /** A file in a tab beside the chat, at the lines when given (1-based, inclusive). */
  openFile?(path: Path, lines?: [number, number] | null): void;
  /** What the thread changed in `path`, in a diff tab. */
  openDiff?(thread: ThreadId, path: Path): void;
  /** The diff row's right-click menu; a plain one when not given. `about`: whether the path is a file, and in a Git repository. */
  diffMenu?(thread: ThreadId, path: Path, about: { file: boolean; repo: boolean }): MenuEntries;
  /** A subagent's transcript in a tab of its own. */
  openSubagent?(thread: ThreadId, tool: string): void;
  /** Show a thread (by its saved id) in the chat. */
  openThread?(row: Row): void;
  /** A hand-off's child in a tab beside the chat. */
  openChild?(row: Row): void;
  /** A canvas by its folder name, from a `chat://canvas/<folder>` link. */
  openCanvas?(folder: string): void;
  /** The Changes side panel, from the changes card. */
  reviewChanges?(thread: ThreadId): void;
  /** A thread's title now, for `chat://thread/<row>` chips. */
  threadTitle?(row: Row): string | null | undefined;
  /** A canvas by its folder, for `chat://canvas/<folder>` chips. */
  canvas?(folder: string): CanvasInfo | null | undefined;
}

export interface ChatContext {
  thread: ThreadId;
  project: ProjectView | null;
  actions: ChatActions;
  onLink: (href: string, event: MouseEvent, target: LinkTarget) => void;
}

export const Ctx = createContext<ChatContext | null>(null);

export function useChat(): ChatContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("A transcript row outside a chat.");
  return ctx;
}

/** A path as the project shows it: under its root, or an added folder's name in front. */
export function relativePath(project: ProjectView | null, path: Path): string {
  if (!project) return path;
  const under = (root: string) => (path.startsWith(root.endsWith("/") ? root : `${root}/`) ? path.slice(root.replace(/\/$/, "").length + 1) : null);
  if (project.path) {
    const rest = under(project.path);
    if (rest !== null) return rest;
  }
  for (const folder of project.folders) {
    const rest = under(folder);
    if (rest !== null) return `${folder.slice(folder.replace(/\/$/, "").lastIndexOf("/") + 1).replace(/\/$/, "")}/${rest}`;
  }
  return path;
}

/** `~/…` for paths under the home folder, as tooltips show them. */
export function tilde(path: Path, home?: string): string {
  const h = home ?? guessHome(path);
  return h && path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

function guessHome(path: string): string | null {
  const m = /^(\/Users\/[^/]+|\/home\/[^/]+)/.exec(path);
  return m ? m[1] : null;
}
