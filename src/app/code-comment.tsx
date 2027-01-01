// Comments on a file's lines or a diff's rows (comments.rs's open_comment for
// code): ⌘ L on a selection, or the `+` atop picked lines, opens the comment
// box by the pointer, on the tab; what's written goes into the thread's
// composer as a chip of those lines. From a window of its own, the chip goes
// to the main window, where the composer is.
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { composerBus } from "../chat/bus";
import { CommentBox } from "../chat/comments";
import { commentChip, diffLinesChip, fileLinesChip } from "../composer";
import type { DiffPick, DiffViewHandle } from "../editor";
import type { Chip, Path } from "../ipc";
import { pointer } from "../lsp";
import { overlayRoot } from "../ui";
import { provide } from "./commands";
import * as ws from "./workspace";

const ADD_CHIP = "add_chip";

/** Put `chip` in the showing thread's composer. */
function place(chip: Chip) {
  const thread = ws.currentThread();
  if (thread != null) composerBus.insertChip(thread, chip);
}

// The main window takes chips from the others, and comes forward with them.
if (typeof window !== "undefined" && !ws.isDetached && "__TAURI_INTERNALS__" in window) {
  void listen<Chip>(ADD_CHIP, ({ payload }) => {
    void getCurrentWindow().setFocus().catch(() => {});
    place(payload);
  }).catch(() => {});
}

/** Lines `first` to `last` (1-based) of `path`, as `text` has them. */
export interface CodeLines {
  path: Path;
  root: Path | null;
  first: number;
  last: number;
  text: string;
}

/**
 * `open(lines)` shows the box where the pointer is; `overlay` is the box.
 * `onAdded` runs once a comment went in (the picked lines let go).
 */
export function useCodeComment(onAdded?: () => void): { open: (lines: CodeLines) => void; overlay: ReactNode } {
  const { open, overlay } = useChipComment(onAdded);
  return { open: ({ path, root, first, last, text }) => open(fileLinesChip(path, root, first, last, text)), overlay };
}

/**
 * A diff pane's comments (panes.rs's lines_mention for diffs): spread `props`
 * on its `DiffView` and draw `overlay`. The gutter's `+` and ⌘ L open the box
 * on the rows picked, or selected; the chip carries them as a unified diff.
 * `path` is the file, absolute.
 */
export function useDiffComment(path: Path | null): { props: { handle: RefObject<DiffViewHandle | null>; onAddPicked: (pick: DiffPick) => void }; overlay: ReactNode } {
  const handle = useRef<DiffViewHandle | null>(null);
  const { open, overlay } = useChipComment(() => handle.current?.clearPicked());
  const add = (pick: DiffPick) => {
    if (!path || !pick.text) return;
    const folders = ws.roots(ws.currentProject());
    const root = folders.find((r) => path === r || path.startsWith(r + "/")) ?? folders[0] ?? null;
    open(diffLinesChip(path, root, pick.span && [pick.span.from, pick.span.to], pick.text));
  };
  const latest = useRef(add);
  latest.current = add;
  useEffect(
    () =>
      provide("add_to_chat", () => {
        // Hidden, or with nothing picked, another view may have something.
        const pick = handle.current?.picked();
        if (!pick) return false;
        latest.current(pick);
      }),
    [],
  );
  return { props: { handle, onAddPicked: add }, overlay };
}

/** The box over `base` (a chip of lines); what's written goes in as a comment on it. */
function useChipComment(onAdded?: () => void): { open: (base: Chip) => void; overlay: ReactNode } {
  const [pending, setPending] = useState<{ base: Chip; at: { x: number; y: number } } | null>(null);
  const close = useCallback((force: boolean) => {
    const written = (document.getElementById("chat-comment-text") as HTMLTextAreaElement | null)?.value.trim();
    if (force || !written) setPending(null);
    return true;
  }, []);
  const submit = (said: string) => {
    // With nothing written there's nothing to add.
    if (!pending || !said.trim()) return;
    const { base } = pending;
    const chip = commentChip(base, base.label, said);
    setPending(null);
    if (ws.isDetached) void emit(ADD_CHIP, chip).catch(() => {});
    else place(chip);
    onAdded?.();
  };
  const overlay = pending
    ? createPortal(<CommentBox at={{ left: pending.at.x, top: pending.at.y + 6, up: false, corner: false }} onSubmit={submit} onClose={close} />, overlayRoot())
    : null;
  return { open: (base) => setPending({ base, at: { x: pointer.x, y: pointer.y } }), overlay };
}
