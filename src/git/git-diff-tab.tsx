import { useEffect, useState, type ReactNode } from "react";
import { ipc, on, useSettings, type Path } from "../ipc";
import { DiffView, ImageDiff, type DiffViewProps, type ImageSide } from "../editor";
import { useDiffLsp } from "../lsp";
import { Markdown } from "../markdown";
import { Button, Stat } from "../ui";
import { useBlameShown, useDiffBlame } from "./diff-blame";
import { blockCount } from "./conflicts";
import { ConflictView } from "./conflict-view";
import * as git from "./ipc";
import { asFailure, failed, run, useRunning, useSnapshotFor, type GitHost } from "./store";
import { isStaged, isUnstaged, stat, type Diff, type ImageData } from "./types";

const MIME: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  tiff: "image/tiff",
  ico: "image/x-icon",
};
const image = (data: ImageData | null): ImageSide | null =>
  data && { src: `data:${MIME[data.format] ?? "application/octet-stream"};base64,${data.bytes}`, bytes: Math.floor((data.bytes.length * 3) / 4) - (data.bytes.endsWith("==") ? 2 : data.bytes.endsWith("=") ? 1 : 0) };

export const renderMarkdown = (text: string) => <Markdown text={text} />;

/**
 * How rows picked in a diff go to the chat (⌘ L, the gutter's `+`): a hook
 * giving `DiffView` its props and the comment box to draw. The shell sets it
 * (shell.tsx), once, before anything draws; on their own the views add nothing.
 */
export const diffHost: { useComment: (source: Path | null) => { props: Partial<DiffViewProps>; overlay: ReactNode } } = { useComment: () => NO_COMMENT };
const NO_COMMENT = { props: {}, overlay: null };

export interface DiffBodyProps {
  path: string;
  diff: { ok: Diff } | { error: string } | null;
  stacked: boolean;
  /** The file, absolute: its language server answers about the diff's words. */
  file?: Path | null;
  /** The file, absolute, even when it's gone: what lines added to the chat are said to be of. */
  source?: Path | null;
  /** Blame both sides, opening a commit where its card says (Git's diffs; not a commit's). */
  onOpenCommit?: (sha: string) => void;
  /** Draw DiffView's own header (the thread's diff), "New file" when `isNew`. */
  header?: boolean;
  isNew?: boolean;
}

/** A diff as read, or why it can't be drawn: loading, binary, large, or an error. */
export function DiffBody({ path, diff, stacked, file = null, source = file, onOpenCommit, header, isNew }: DiffBodyProps) {
  const settings = useSettings();
  const text = diff && "ok" in diff && diff.ok.kind === "text" ? diff.ok : null;
  const lsp = useDiffLsp(text ? file : null, text?.new ?? null);
  const shown = useBlameShown();
  const blame = useDiffBlame(text && onOpenCommit && shown ? file : null, text?.old ?? null, text?.new ?? null);
  // ⌘ L and the gutter's `+`: a comment on those rows, into the composer.
  const comment = diffHost.useComment(source);
  if (!diff) return <DiffView path={path} state={{ kind: "loading" }} />;
  if ("error" in diff) return <DiffView path={path} state={{ kind: "error", message: diff.error }} />;
  const d = diff.ok;
  switch (d.kind) {
    case "text":
      return (
        <>
          <DiffView
            path={path}
            old={isNew ? null : d.old}
            new={d.new}
            header={header}
            tabWidth={settings?.tab_width ?? undefined}
            guides={settings?.indent_guides ?? true}
            lsp={lsp}
            renderMarkdown={renderMarkdown}
            blame={blame}
            showBlame={shown && !!blame}
            onOpenCommit={onOpenCommit}
            {...comment.props}
          />
          {comment.overlay}
        </>
      );
    case "image":
      return <ImageDiff old={image(d.old)} new={image(d.new)} stacked={stacked} />;
    case "large":
      return <DiffView path={path} state={{ kind: "large" }} />;
    default:
      return <DiffView path={path} state={{ kind: "binary" }} />;
  }
}

/** Side by side or stacked, for an image's change; saved in the settings. */
export function ImageLayout() {
  const stacked = useSettings()?.image_diff_stacked ?? false;
  const set = (value: boolean) => value !== stacked && ipc.updateSettings({ image_diff_stacked: value });
  return (
    <div className="git-image-layout">
      <Button variant="ghost" icon="columns" size="xs" selected={!stacked} tooltip="Side by side" onClick={() => set(false)} />
      <Button variant="ghost" icon="rows" size="xs" selected={stacked} tooltip="Stacked" onClick={() => set(true)} />
    </div>
  );
}

export interface GitDiffTabProps extends GitHost {
  /** The file, absolute. */
  path: Path;
  staged: boolean;
  onOpenFile: (path: Path) => void;
  /**
   * The file was staged or unstaged whole: nothing is left on this side and
   * the other has it. The app's shell turns its tabs itself, showing or not
   * (FollowStaging in shell.tsx); this is for a view on its own.
   */
  onFollow?: (staged: boolean) => void;
}

/**
 * One side of a changed file (HEAD → Index, or Index → Working tree), or a
 * conflicted file to settle block by block.
 */
export function GitDiffTab({ path, staged, onOpenFile, onFollow, ...host }: GitDiffTabProps) {
  const snapshot = useSnapshotFor(path);
  const stacked = useSettings()?.image_diff_stacked ?? false;
  const root = snapshot?.root ?? null;
  const relative = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : null;
  const entry = snapshot?.entries.find((e) => e.path === relative && (staged ? isStaged(e) : isUnstaged(e))) ?? null;
  const other = snapshot?.entries.find((e) => e.path === relative && (staged ? isUnstaged(e) : isStaged(e))) ?? null;
  const [diff, setDiff] = useState<{ ok: Diff } | { error: string } | null>(null);
  // The file changing on disk may leave the snapshot as it was (same counts): read the diff again then too.
  const [touched, setTouched] = useState(0);
  const running = useRunning(snapshot?.root ?? null);
  const folder = snapshot?.root ?? path;

  useEffect(() => {
    ipc.watchFile(path).catch(() => {});
    const stop = on("file_changed", (e) => e.path === path && setTouched((n) => n + 1));
    return () => {
      stop();
      ipc.unwatchFile(path).catch(() => {});
    };
  }, [path]);

  const entryKey = entry ? JSON.stringify(entry) : null;
  useEffect(() => {
    if (!snapshot) return;
    if (!entry) {
      if (other && onFollow) onFollow(!staged);
      else setDiff({ error: `Nothing ${staged ? "staged" : "unstaged"} in this file now.` });
      return;
    }
    let live = true;
    git
      .diff(snapshot.root, entry, staged)
      .then((d) => live && setDiff({ ok: d }))
      .catch((e) => live && setDiff({ error: String(e) }));
    return () => {
      live = false;
    };
  }, [snapshot?.root, entryKey, staged, touched, !!other]);

  const conflict = diff && "ok" in diff && diff.ok.kind === "conflict" ? diff.ok : null;
  const left = conflict?.text != null ? blockCount(conflict.text) : null;
  const busy = running !== null;
  const settle = (side: "current" | "incoming" | null) => {
    if (!relative) return;
    run(folder, side ? { kind: "take_side", value: { paths: [relative], side } } : { kind: "stage", value: [relative] }, host);
  };
  const counts = entry && !conflict ? stat(entry, staged) : null;

  const title = conflict ? (left === 0 ? "Conflict · settled, not yet marked resolved" : left === null ? "Conflict" : `Conflict · ${left} to settle`) : staged ? "Staged · HEAD → Index" : "Unstaged · Index → Working tree";

  return (
    <div className="git-tab">
      <div className="git-tab-head">
        <span className="git-tab-title">{title}</span>
        {counts && <Stat adds={counts[0]} dels={counts[1]} />}
        <div className="git-grow" />
        {diff && "ok" in diff && diff.ok.kind === "image" && <ImageLayout />}
        {conflict && (
          <>
            <Button variant="ghost" size="xs" disabled={busy} tooltip="Settle the whole file with what was checked out" onClick={() => settle("current")}>
              Accept All Current
            </Button>
            <Button variant="ghost" size="xs" disabled={busy} tooltip="Settle the whole file with what was being brought in" onClick={() => settle("incoming")}>
              Accept All Incoming
            </Button>
            <Button variant={left === 0 ? "primary" : "ghost"} size="xs" disabled={busy} tooltip="Stage the file as it stands now" onClick={() => settle(null)}>
              Mark resolved
            </Button>
          </>
        )}
        <Button variant="ghost" size="xs" onClick={() => onOpenFile(path)}>
          Open file
        </Button>
      </div>
      <div className="git-tab-body">
        {conflict ? (
          <ConflictView
            path={path}
            text={conflict.text}
            busy={busy}
            onTake={(index, take) =>
              git
                .resolveConflict(path, conflict.text!, index, take)
                .then((text) => setDiff({ ok: { kind: "conflict", text } }))
                .catch((e) => failed(folder, asFailure(e, "Resolve"), host))
                .finally(() => git.refresh())
            }
          />
        ) : (
          <DiffBody path={path} diff={diff} stacked={stacked} file={path} onOpenCommit={root ? (sha) => host.onOpen({ kind: "commits", root, sha }) : undefined} />
        )}
      </div>
    </div>
  );
}
