// The git views as the app shell mounts them (src/app/contracts.ts): the
// Changes page from the project's folders, and a git tab from its kind. What
// the views need from the shell (the thread, opening tabs) is filled in here.
import { useLayoutEffect } from "react";
import { useCurrent } from "../app/current";
import type { Tab } from "../app/tabs";
import * as ws from "../app/workspace";
import { useDiffComment } from "../app/code-comment";
import type { Path } from "../ipc";
import { EmptyState } from "../ui";
import { ChangesPage as Page, RepoPicker as Picker, type ChangesPageProps } from "./changes-page";
import { CommitDiffTab, CommitsTab } from "./commits-tab";
import { diffHost, GitDiffTab } from "./git-diff-tab";
import { GitOutputTab } from "./git-output-tab";
import { commitToShow, useSnapshotFor, type GitHost } from "./store";
import { isStaged, isUnstaged, type GitTab } from "./types";

/** Open a git view's tab in the shell; a commit to show goes to its graph. */
function open(tab: GitTab) {
  if (tab.kind === "commits") {
    if (tab.sha) commitToShow.set(tab.root, tab.sha);
    ws.openTab({ kind: "commits", root: tab.root });
  } else ws.openTab(tab);
}

const openFile = (path: Path) => ws.openTab({ kind: "file", path });

// Rows picked in a diff become comments in the composer.
diffHost.useComment = useDiffComment;

// Brought up, not toggled: a pull that stops on a conflict mustn't shut the page it's already on.
export const shellHost: GitHost = { onOpen: open, onShowChanges: () => ws.openSide("changes") };

type ShellProps = { folders: Path[]; projectId?: number } & Partial<ChangesPageProps>;

/** The side panel's Changes page, for the current project and thread. */
export function ChangesPage(props: ShellProps) {
  const { thread, tab } = useCurrent();
  const kind = tab?.kind;
  const active = kind && (kind.kind === "git_diff" || kind.kind === "commits" || kind.kind === "commit_diff" || kind.kind === "git_output") ? (kind as GitTab) : null;
  return (
    <Page
      thread={thread?.meta.id ?? null}
      worktrees={thread?.meta.worktrees}
      active={active}
      onOpenFile={openFile}
      {...shellHost}
      {...props}
    />
  );
}

/** Which repository the Changes page shows, for the side panel's heading. */
export function RepoPicker({ folders }: { folders: Path[] }) {
  const { thread } = useCurrent();
  return <Picker folders={folders} thread={thread?.meta.id ?? null} worktrees={thread?.meta.worktrees} />;
}

/**
 * Keeps a git diff's tab on the side its file's change is on, showing or not:
 * staged or unstaged whole, the tab turns to the other side, or goes when that
 * side has a tab already. Draws nothing; the shell mounts one per diff tab.
 */
export function FollowStaging({ tab, path, staged }: { tab: Tab; path: Path; staged: boolean }) {
  const snapshot = useSnapshotFor(path);
  const entries = snapshot?.entries.filter((e) => `${snapshot.root}/${e.path}` === path) ?? [];
  const moved = !entries.some(staged ? isStaged : isUnstaged) && entries.some(staged ? isUnstaged : isStaged);
  // Before the frame is drawn, or the tab would flash as out of date.
  useLayoutEffect(() => {
    if (!moved) return;
    const view = ws.view();
    const other = view?.tabs.find((t) => t.kind.kind === "git_diff" && t.kind.path === path && t.kind.staged === !staged);
    if (other && (other.pinned || !tab.pinned)) {
      if (view?.active === tab.id) ws.activate(other.id);
      ws.closeTab(tab.id, { force: true });
    } else ws.replaceTab(tab.id, { kind: "git_diff", path, staged: !staged });
  }, [moved, tab.id, path, staged]);
  return null;
}

/** A git tab's content, by its kind. */
export function GitTabView({ kind }: { kind: GitTab; active?: boolean }) {
  switch (kind.kind) {
    case "git_diff":
      return (
        <GitDiffTab
          key={`${kind.path}:${kind.staged}`}
          path={kind.path}
          staged={kind.staged}
          onOpenFile={openFile}
          {...shellHost}
        />
      );
    case "commits":
      // A graph tab that names no repository has nothing to read (the old tab before the Git panel opened one).
      if (!kind.root) return <EmptyState icon="graph" title="Commits" detail="Open the commit graph from the Git panel." />;
      return <CommitsTab root={kind.root} sha={kind.sha} onOpenFile={openFile} {...shellHost} />;
    case "commit_diff":
      return <CommitDiffTab root={kind.root} sha={kind.sha} path={kind.path} onOpenFile={openFile} {...shellHost} />;
    case "git_output":
      return <GitOutputTab root={kind.root} />;
  }
}
