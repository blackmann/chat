// What the tab showing holds (chrome.rs's `content`). The chat, file tabs
// and terminals stay mounted while another tab shows (hidden), so a
// transcript keeps its place, an editor its undo, a shell its screen; the
// rest are drawn only while they show. A tab gone out of date says why.
import { useEffect, useState } from "react";
import { BrowserTab } from "../browser";
import { ChatView, SubagentView, ThreadPane } from "../chat";
import { DiffView, type DiffState } from "../editor";
import { DiffBody, FollowStaging, GitTabView, useSnapshotFor, type GitTab } from "../git";
import { ipc, useSettings, type ProjectId, type ThreadId } from "../ipc";
import { ServerLogView } from "../lsp";
import { matchRange, ProjectSearchView } from "../search";
import { Icon } from "../ui";
import { TerminalView } from "../terminal/terminal-view";
import { chatActions } from "./actions";
import { useCurrent, useGit } from "./current";
import { useMissing } from "./env";
import { FileTab, revealInFile, unsaved } from "./file-tab";
import { staleReason } from "./names";
import { openFile } from "./shell";
import type { Tab } from "./tabs";
import { openTab, terminalId } from "./workspace";

export { ChatView };

export function Content() {
  const { project, view, tab, thread, roots } = useCurrent();
  const missing = useMissing();
  const snapshots = useGit(roots);
  if (!project || !view) return null;
  const active = tab?.id ?? -1;
  const gitCurrent = (path: string, staged: boolean) => {
    const s = snapshots.find((s) => s && path.startsWith(s.root + "/"));
    if (!s) return null;
    const rel = path.slice(s.root.length + 1);
    return s.entries.some((e) => e.path === rel && (staged ? e.index !== " " && e.index !== "?" : e.worktree !== " "));
  };
  // Git diff tabs say for themselves when they're out of date.
  const stale = tab && tab.kind.kind !== "git_diff" ? staleReason(tab.kind, { missing, meta: thread?.meta ?? null, gitCurrent }) : null;

  const panes = view.tabs.flatMap((t) => {
    const shown = t.id === active;
    const kept = t.kind.kind === "chat" || t.kind.kind === "file" || t.kind.kind === "terminal";
    if (!shown && !kept) return [];
    return [
      <div key={t.id} className="pane" hidden={!shown} data-kind={t.kind.kind} data-drop-zone={t.kind.kind === "chat" ? "chat" : undefined}>
        <Pane tab={t} shown={shown} project={project.id} roots={roots} thread={view.thread} />
      </div>,
    ];
  });
  return (
    <div className="content">
      {stale && (
        <div className="banner">
          <Icon name="triangle-alert" size={13} className="amber" />
          <span className="grow">{stale}</span>
        </div>
      )}
      <div className="panes">{panes}</div>
      {view.tabs.map((t) => t.kind.kind === "git_diff" && <FollowStaging key={t.id} tab={t} path={t.kind.path} staged={t.kind.staged} />)}
    </div>
  );
}

function Pane({ tab, shown, project, roots, thread }: { tab: Tab; shown: boolean; project: ProjectId; roots: string[]; thread: ThreadId | null }) {
  const settings = useSettings();
  const kind = tab.kind;
  switch (kind.kind) {
    case "chat":
      return <ChatView threadId={thread} active={shown} actions={chatActions} />;
    case "file":
      return <FileTab tabId={tab.id} path={kind.path} active={shown} />;
    case "terminal":
      return <TerminalView id={terminalId(project, kind.cwd)} cwd={kind.cwd} active={shown} fontFamily={settings?.terminal_font ?? undefined} fontSize={settings?.terminal_font_size ?? undefined} />;
    case "diff":
      return thread == null ? null : <ThreadDiff thread={thread} path={kind.path} />;
    case "subagent":
      return thread == null ? null : <SubagentView threadId={thread} toolId={kind.id} actions={chatActions} />;
    case "thread":
      return <ThreadPane row={kind.row} actions={chatActions} />;
    case "git_diff":
    case "commits":
    case "commit_diff":
    case "git_output":
      return <GitTabView kind={kind as GitTab} active={shown} />;
    case "server_log":
      return <ServerLogView name={kind.name} root={kind.root} />;
    case "search":
      return <ProjectSearchView project={project} roots={roots} isDirty={unsaved} onOpen={openMatch} />;
    case "browser":
      return <BrowserTab id={kind.id} />;
  }
}

/** A search result's file, at its line, with the match selected when there's one. */
function openMatch(path: string, line: number, first: [number, number] | null) {
  openFile(path, [line + 1, line + 1]);
  if (first) revealInFile(path, [line + 1, line + 1], (text) => matchRange(text, line, first));
}

/** The thread's change to a file: before its first edit, after its last. */
function ThreadDiff({ thread, path }: { thread: ThreadId; path: string }) {
  const { thread: current } = useCurrent();
  const [sides, setSides] = useState<[string | null, string] | null>(null);
  const [state, setState] = useState<DiffState | undefined>({ kind: "loading" });
  const change = current?.meta.changes.find((c) => c.path === path);
  useEffect(() => {
    let live = true;
    ipc
      .changeSides(thread, path)
      .then((s) => {
        if (!live) return;
        setSides(s);
        setState(s ? undefined : { kind: "error", message: "This thread hasn't changed this file." });
      })
      .catch((e) => live && setState({ kind: "error", message: String(e) }));
    return () => {
      live = false;
    };
  }, [thread, path, change?.adds, change?.dels]);
  const root = useSnapshotFor(path)?.root;
  if (state || !sides) return <DiffView path={path} old={sides?.[0] ?? null} new={sides?.[1] ?? ""} state={state} header />;
  // Drawn as Git's diffs are, with blame and the file's language server; the header says it's the thread's.
  return (
    <DiffBody
      path={path}
      diff={{ ok: { kind: "text", old: sides[0] ?? "", new: sides[1] } }}
      stacked={false}
      file={path}
      header
      isNew={sides[0] === null}
      onOpenCommit={root ? (sha) => void openTab({ kind: "commits", root, sha }) : undefined}
    />
  );
}
