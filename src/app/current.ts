// What most of the chrome reads: the project and thread showing, their
// lists, and each folder's Git reading when the git views are built.
import { useProjects, useThread, useThreads, type Path } from "../ipc";
import { roots, useWorkspace } from "./workspace";

export function useCurrent() {
  const ws = useWorkspace();
  const projects = useProjects();
  const project = projects.find((p) => p.id === ws.project) ?? null;
  const view = ws.project != null ? (ws.views[ws.project] ?? null) : null;
  const threads = useThreads(ws.project);
  const thread = useThread(view?.thread ?? null);
  const tab = view?.tabs.find((t) => t.id === view.active) ?? null;
  return { ws, projects, project, view, tab, roots: roots(project), threads, thread };
}

// ── Git, from the git views' store (src/git/store.ts) when it's there ──────

export interface GitEntry {
  path: string;
  index: string;
  worktree: string;
}
export interface GitSnapshot {
  root: Path;
  branch: string;
  entries: GitEntry[];
}
interface GitStoreModule {
  useReads: (folders: Path[]) => ({ snapshot: GitSnapshot | null } | null)[];
}
const gitModule = Object.values(import.meta.glob<GitStoreModule>("../git/store.ts", { eager: true }))[0];
const noReads = (folders: Path[]) => folders.map(() => null);

/** Each folder's Git snapshot, watched while the view shows; nulls without the git views. */
export function useGit(folders: Path[]): (GitSnapshot | null)[] {
  const reads = (gitModule?.useReads ?? noReads)(folders);
  return reads.map((r) => r?.snapshot ?? null);
}

/** A change's letter as the Files page shows it, and its colour (side.rs's change_mark). */
export function changeMark(status: string): [letter: string, color: string] {
  switch (status) {
    case "?":
    case "A":
      return [status === "?" ? "U" : "A", "var(--green)"];
    case "D":
      return ["D", "var(--red)"];
    case "U":
      return ["!", "var(--red)"];
    case "R":
    case "C":
      return ["R", "var(--blue)"];
    default:
      return ["M", "var(--amber)"];
  }
}

/** Which change a folder shows when it holds several: conflicts, edits, deletions, renames, new files. */
export function changeWeight(status: string): number {
  return status === "U" ? 5 : status === "D" ? 3 : status === "R" || status === "C" ? 2 : status === "?" || status === "A" ? 1 : 4;
}

/** An entry's status as the tree shows it: its unstaged side when it has one. */
export const entryStatus = (e: GitEntry) => (e.worktree !== " " && e.worktree !== "" ? e.worktree : e.index);
