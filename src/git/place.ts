// Which repository the Changes page shows: a project folder or a submodule
// checked out in one, and which checkout of it (worktree): one picked here,
// else the worktree the thread's agent reported, else the folder itself.
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { Path } from "../ipc";
import { useReads } from "./store";

/** What the shell knows of where the page is. */
export interface GitScope {
  /** The project's folders. */
  folders: Path[];
  /** Worktrees the thread's agent reported, by project folder. */
  worktrees?: Record<Path, Path>;
  /** The thread shown, whose worktree picks are its own; null outside one. */
  thread?: number | null;
}

const picks = new Map<string, Path>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
function pick(key: string, value: Path | null) {
  if (value === null) picks.delete(key);
  else picks.set(key, value);
  version++;
  listeners.forEach((l) => l());
}
const usePicks = () => useSyncExternalStore(subscribe, () => version);

const repoKey = (folders: Path[]) => `repo\n${folders.join("\n")}`;
const treeKey = (thread: number | null | undefined, folder: Path) => `tree\n${thread ?? ""}\n${folder}`;

// The agent's word is newer than a checkout picked before it (workspace.rs's on_worktree).
if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
  listen<{ thread: number; folder: Path }>("worktree_reported", ({ payload }) => pick(treeKey(payload.thread, payload.folder), null)).catch(() => {});
}

/** Whether two paths name the same folder, spelled with or without a trailing slash. */
export const sameDir = (a: Path, b: Path) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

export interface GitPlace {
  /** The folder (or submodule) shown; null with no project. */
  folder: Path | null;
  /** The checkout read for it. */
  tree: Path | null;
  /** Each project folder, with the submodules checked out in its repository. */
  repos: { root: Path; subs: Path[] }[];
  /** A submodule is shown, rather than a project folder. */
  nested: boolean;
  treeFor: (folder: Path) => Path;
  showRepo: (path: Path) => void;
  /** Show another checkout of `folder`; the default one drops the pick. */
  showTree: (folder: Path, tree: Path) => void;
}

export function useGitPlace({ folders, worktrees = {}, thread = null }: GitScope): GitPlace {
  usePicks();
  const treeFor = (folder: Path) => picks.get(treeKey(thread, folder)) ?? worktrees[folder] ?? folder;
  // Each folder's checkout is read, for its submodules and the picker's details.
  const rootReads = useReads(folders.map(treeFor));
  const repos = folders.map((root, i) => ({ root, subs: rootReads[i]?.snapshot?.submodules ?? [] }));
  const picked = picks.get(repoKey(folders));
  const isSub = (p: Path) => repos.some((r) => r.subs.includes(p));
  const folder = picked && (folders.includes(picked) || isSub(picked)) ? picked : (folders[0] ?? null);
  return {
    folder,
    tree: folder ? treeFor(folder) : null,
    repos,
    nested: !!folder && isSub(folder),
    treeFor,
    showRepo: (path) => pick(repoKey(folders), path),
    showTree: (folder, tree) => {
      const fallback = worktrees[folder] ?? folder;
      pick(treeKey(thread, folder), sameDir(fallback, tree) ? null : tree);
    },
  };
}
