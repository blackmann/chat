// Comments on a file's lines (comments.rs's open_comment for code): ⌘ L on a
// selection, or the `+` atop picked lines, opens the comment box by the
// pointer, on the file's tab; what's written goes into the thread's composer
// as a chip of those lines. From a window of its own, the chip goes to the
// main window, where the composer is.
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { composerBus } from "../chat/bus";
import { CommentBox } from "../chat/comments";
import { commentChip, fileLinesChip } from "../composer";
import type { Chip, Path } from "../ipc";
import { pointer } from "../lsp";
import { overlayRoot } from "../ui";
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
  const [pending, setPending] = useState<{ lines: CodeLines; at: { x: number; y: number } } | null>(null);
  const close = useCallback((force: boolean) => {
    const written = (document.getElementById("chat-comment-text") as HTMLTextAreaElement | null)?.value.trim();
    if (force || !written) setPending(null);
    return true;
  }, []);
  const submit = (said: string) => {
    // With nothing written there's nothing to add.
    if (!pending || !said.trim()) return;
    const { path, root, first, last, text } = pending.lines;
    const base = fileLinesChip(path, root, first, last, text);
    const chip = commentChip(base, base.label, said);
    setPending(null);
    if (ws.isDetached) void emit(ADD_CHIP, chip).catch(() => {});
    else place(chip);
    onAdded?.();
  };
  const overlay = pending
    ? createPortal(<CommentBox at={{ left: pending.at.x, top: pending.at.y + 6, up: false, corner: false }} onSubmit={submit} onClose={close} />, overlayRoot())
    : null;
  return { open: (lines) => setPending({ lines, at: { x: pointer.x, y: pointer.y } }), overlay };
}
