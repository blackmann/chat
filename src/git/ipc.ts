// Typed wrappers over the backend's git commands (src-tauri/src/git.rs).
import { invoke } from "@tauri-apps/api/core";
import type { Path } from "../ipc";
import type { ChangedFile, CommitDetail, Diff, Done, Entry, GitRead, LogRead, Operation, PullRequest, Take } from "./types";

/** Show a checkout: its reading now; `git:{key}` pushes follow. Counted: pair with `unwatch`. */
export const watch = (folder: Path) => invoke<GitRead>("git_watch", { folder });
export const unwatch = (folder: Path) => invoke<void>("git_unwatch", { folder });
/** Read every watched checkout again soon. */
export const refresh = () => invoke<void>("git_refresh");
/** Rejects with a GitFailure. */
export const operate = (folder: Path, operation: Operation) => invoke<Done>("git_operate", { folder, operation });
export const init = (folder: Path) => invoke<void>("git_init", { folder });
/** Fetch quietly, at most every few minutes a repository; says whether it did. */
export const fetchQuietly = (folder: Path) => invoke<boolean>("git_fetch_quietly", { folder });
/** A commit message from the default agent; null when stopped by asking again. Rejects with a GitFailure. */
export const writeMessage = (folder: Path) => invoke<string | null>("git_write_message", { folder });
export const writing = (folder: Path) => invoke<boolean>("git_writing", { folder });
export const diff = (root: Path, entry: Entry, staged: boolean) => invoke<Diff>("git_diff", { root, entry, staged });
/** Settle the `index`th conflict as shown in `shown`; says the file's text now. */
export const resolveConflict = (file: Path, shown: string, index: number, take: Take) =>
  invoke<string>("git_resolve_conflict", { file, shown, index, take });
/** History, unless the refs still point where `known` says (then null). */
export const log = (root: Path, branch: string | null, known: string | null) => invoke<LogRead | null>("git_log", { root, branch, known });
export const commitDetail = (root: Path, sha: string) => invoke<CommitDetail>("git_commit_detail", { root, sha });
export const commitDiff = (root: Path, sha: string, parent: string | null, file: ChangedFile) =>
  invoke<Diff>("git_commit_diff", { root, sha, parent, file });
export const remoteLink = (file: Path, lines: [number, number] | null, permalink: boolean) =>
  invoke<string>("git_remote_link", { file, lines, permalink });
export const pullRequest = (root: Path) => invoke<PullRequest | null>("git_pull_request", { root });
