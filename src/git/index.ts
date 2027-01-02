// Git: the Changes page, its diff tabs, the commit graph and the output tab.
//
// For the app shell (src/app/contracts.ts): `ChangesPage` ({ folders,
// projectId }) in the side panel, `RepoPicker` ({ folders }) in its heading
// while Changes shows, and `GitTabView` ({ kind }) for the git tab kinds. They
// read the current thread and open tabs through src/app themselves.
//
// The views on their own, taking everything as props (the #git demo uses them):
//   <ChangesView folders thread worktrees active onOpen onOpenFile onShowChanges onAskAgent />
//   git_diff    → <GitDiffTab path staged onFollow onOpen onOpenFile />
//   commits     → <CommitsTab root sha onOpen onOpenFile />
//   commit_diff → <CommitDiffTab root sha path onOpen onOpenFile />
//   git_output  → <GitOutputTab root />
// `onOpen(tab)` opens a `GitTab`; `onShowChanges()` brings the page up when an
// operation stops on conflicts. State comes from the backend's `git:{key}`
// pushes; nothing polls.
import "./git.css";

export { ChangesPage, RepoPicker, GitTabView, FollowStaging, shellHost } from "./shell";
export { ChangesPage as ChangesView, RepoPicker as RepoPickerView, type ChangesPageProps } from "./changes-page";
export { GitDiffTab, DiffBody, renderMarkdown, type GitDiffTabProps } from "./git-diff-tab";
export { blameShown, useBlameShown, useDiffBlame } from "./diff-blame";
export { CommitsTab, CommitDiffTab, Avatar, type CommitsTabProps, type CommitDiffTabProps } from "./commits-tab";
export { ConflictView } from "./conflict-view";
export { GitOutputTab } from "./git-output-tab";
export { throwConfetti } from "./confetti";
export { useGitPlace, type GitScope, type GitPlace } from "./place";
export { useRead, useSnapshotFor, readStore, snapshotFor, type GitHost } from "./store";
export { sameTab, type GitTab, type Snapshot, type Entry, type GitRead } from "./types";
export * as gitIpc from "./ipc";
