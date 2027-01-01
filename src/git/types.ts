// What the backend's git commands (src-tauri/src/git.rs, over core::git) send
// and take. Status letters are one-character strings; line counts are
// [added, removed] pairs, or null for binaries and untouched sides.
import type { Path } from "../ipc";

export type Stat = [adds: number, dels: number] | null;

export interface Submodule {
  modified: boolean;
  untracked: boolean;
  ahead: number;
  behind: number;
  /** Its checkout is at another commit than the parent's index records: a pointer move to stage. */
  unstaged_commit: boolean;
}

export interface Entry {
  path: string;
  original: string | null;
  /** `M`, `A`, `D`, `R`, `C`, `U`, `?` or a space. */
  index: string;
  worktree: string;
  staged_stat: Stat;
  unstaged_stat: Stat;
  submodule: Submodule | null;
}

export type InProgress = "merge" | "rebase" | "cherry_pick" | "revert";

export interface Stash {
  index: number;
  message: string;
  branch: string | null;
  when: string;
}

export interface Worktree {
  path: Path;
  branch: string | null;
}

export interface CommitFile {
  path: string;
  status: string;
  stat: Stat;
}

export interface LastCommit {
  message: string;
  has_parent: boolean;
  files: CommitFile[];
}

export interface Snapshot {
  root: Path;
  git_dir: Path;
  branch: string;
  entries: Entry[];
  upstream: string | null;
  ahead: number;
  behind: number;
  state: InProgress | null;
  last_commit: LastCommit | null;
  worktrees: Worktree[];
  stashes: Stash[];
  local_branches: string[];
  detached: boolean;
  submodules: Path[];
  head_branches: string[];
  remote_branches: string[];
}

/** A watched checkout as last read: a snapshot, or why there is none. */
export interface GitRead {
  folder: Path;
  /** Its pushes come as `git:{key}`. */
  key: string;
  snapshot: Snapshot | null;
  error: string | null;
}

export interface GitFailure {
  what: string;
  output: string;
  /** Git's `error:`/`fatal:` line, for a toast. */
  summary: string | null;
  /** Files left in conflict, when it stopped on them rather than failed. */
  conflicts: number;
}

export interface PullRequest {
  branch: string;
  url: string;
  merge_request: boolean;
}

/** An operation that landed; a push off the main branch offers a pull request. */
export interface Done {
  pull_request: PullRequest | null;
}

export type Side = "current" | "incoming";
export type Take = "current" | "incoming" | "both";

export type Operation =
  | { kind: "stage"; value: string[] }
  | { kind: "unstage"; value: string[] }
  | { kind: "commit"; value: string }
  | { kind: "push" }
  | { kind: "fetch" }
  | { kind: "pull"; value: { rebase: boolean } }
  | { kind: "sync" }
  | { kind: "take_side"; value: { paths: string[]; side: Side } }
  | { kind: "abort"; value: InProgress }
  | { kind: "continue"; value: InProgress }
  | { kind: "amend"; value: { message: string; drop: string[] } }
  | { kind: "undo_commit" }
  | { kind: "discard"; value: { entries: Entry[]; staged: boolean } }
  | { kind: "stash"; value: { staged_only: boolean } }
  | { kind: "stash_pop"; value: number }
  | { kind: "stash_apply"; value: number }
  | { kind: "stash_drop"; value: number }
  | { kind: "switch"; value: string }
  | { kind: "switch_remote"; value: string }
  | { kind: "create_branch"; value: string };

export interface ImageData {
  format: string;
  /** Base64. */
  bytes: string;
}

export type Diff =
  | { kind: "text"; old: string; new: string }
  | { kind: "image"; old: ImageData | null; new: ImageData | null }
  | { kind: "binary" }
  | { kind: "large" }
  | { kind: "conflict"; text: string | null };

export type RefKind = "head" | "branch" | "remote" | "tag";

export interface Ref {
  name: string;
  kind: RefKind;
}

export interface LogCommit {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  /** Seconds since the epoch. */
  time: number;
  subject: string;
  refs: Ref[];
}

export type Seg = { kind: "pass"; lane: number; color: number } | { kind: "join"; from: number; color: number } | { kind: "leave"; to: number; color: number };

export interface GraphRow {
  lane: number;
  color: number;
  merge: boolean;
  segs: Seg[];
}

export interface Graph {
  rows: GraphRow[];
  lanes: number;
}

export interface LogRead {
  tips: string;
  commits: LogCommit[];
  graph: Graph;
  branches: string[];
}

export interface ChangedFile {
  path: string;
  old_path: string | null;
  status: string;
  stat: Stat;
}

export interface CommitDetail {
  sha: string;
  parents: string[];
  author: string;
  email: string;
  time: number;
  message: string;
  files: ChangedFile[];
}

/** The tabs the git views open, for the shell to key and title them. */
export type GitTab =
  /** One side of a changed file: Staged (HEAD → index) or Unstaged (index → working tree). */
  | { kind: "git_diff"; path: Path; staged: boolean }
  /** A repository's commit graph, at a commit if `sha` is set. */
  | { kind: "commits"; root: Path; sha?: string }
  /** A commit's change to one file (`path` relative to `root`). */
  | { kind: "commit_diff"; root: Path; sha: string; path: string }
  /** What the last failed Git command in a checkout (`root`, the folder it ran in) printed. */
  | { kind: "git_output"; root: Path };

/** Whether two tabs are the same tab. */
export function sameTab(a: GitTab | null | undefined, b: GitTab | null | undefined): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case "git_diff":
      return b.kind === "git_diff" && a.path === b.path && a.staged === b.staged;
    case "commits":
      return b.kind === "commits" && a.root === b.root;
    case "commit_diff":
      return b.kind === "commit_diff" && a.root === b.root && a.sha === b.sha && a.path === b.path;
    case "git_output":
      return b.kind === "git_output" && a.root === b.root;
  }
}

// ── Entry helpers, as core::git's ───────────────────────────────────────────

export const conflict = (e: Entry) =>
  e.index === "U" || e.worktree === "U" || (e.index === "A" && e.worktree === "A") || (e.index === "D" && e.worktree === "D");
export const untracked = (e: Entry) => e.index === "?";
export const isStaged = (e: Entry) => !conflict(e) && e.index !== " " && e.index !== "?";
export const isUnstaged = (e: Entry) => conflict(e) || e.worktree !== " ";
/** The file's change on one side. */
export const status = (e: Entry, staged: boolean) => (conflict(e) ? "U" : untracked(e) ? "?" : staged ? e.index : e.worktree);
export const stat = (e: Entry, staged: boolean) => (staged ? e.staged_stat : e.unstaged_stat);
/** A submodule with only edits inside has no new commit for the parent to record. */
export const canStage = (e: Entry) => !e.submodule || e.submodule.unstaged_commit;
/** A rename already recorded in the index has no old path left to add. */
export const paths = (e: Entry) => [...(e.original ? [e.original] : []), e.path];
export const stagePaths = (e: Entry) => (e.worktree === "R" || e.worktree === "C" ? paths(e) : [e.path]);
/** Discarding this side sends the file to the Trash: Git keeps no copy to go back to. */
export const discardTrashes = (e: Entry, staged: boolean) => {
  const side = staged ? e.index : e.worktree;
  return untracked(e) || side === "R" || side === "C" || (staged && e.index === "A");
};

export const pushed = (s: Snapshot) => s.upstream !== null && s.ahead === 0;
export const canPush = (s: Snapshot) => s.last_commit !== null && (s.upstream === null || s.ahead > 0);
export const canPull = (s: Snapshot) => s.upstream !== null && s.behind > 0;
export const conflicts = (s: Snapshot) => s.entries.filter(conflict).length;

export const stateName = (s: InProgress) => ({ merge: "merge", rebase: "rebase", cherry_pick: "cherry-pick", revert: "revert" })[s];

export const plural = (n: number) => (n === 1 ? "" : "s");
export const short = (sha: string) => sha.slice(0, 7);
export const subject = (message: string) => message.split("\n")[0] ?? "";

/** What changed in a submodule, as its row says it: "3 new commits · changes inside". */
export function submoduleSummary(s: Submodule): string {
  const parts: string[] = [];
  const { ahead: a, behind: b } = s;
  if (a && !b) parts.push(`${a} new commit${plural(a)}`);
  else if (!a && b) parts.push(`${b} commit${plural(b)} back`);
  else if (a && b) parts.push(`${a} ahead, ${b} behind`);
  if (s.modified) parts.push("changes inside");
  else if (s.untracked) parts.push("untracked files inside");
  return parts.length ? parts.join(" · ") : "pointer moved";
}

/** Whether `name` would make a valid branch name, by `git check-ref-format`'s rules. */
export function validBranchName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "@" &&
    !name.startsWith("-") &&
    !name.endsWith(".") &&
    !name.endsWith(".lock") &&
    !name.includes("..") &&
    !name.includes("@{") &&
    ![...name].some((c) => /[\s\p{Cc}]/u.test(c) || "~^:?*[\\".includes(c)) &&
    name.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock"))
  );
}
