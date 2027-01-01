// What each thread's composer held when it last showed another thread, kept
// for the session (as the GPUI workspace's `drafts`), and where the chat
// view's file drops go.
import { useSyncExternalStore } from "react";
import type { Path, ThreadId } from "../ipc/types";
import type { Draft } from "./doc";

export interface Saved {
  draft: Draft;
  anchor: number;
  head: number;
}

const saved = new Map<ThreadId, Saved>();

export const drafts = {
  take(thread: ThreadId): Saved | undefined {
    const s = saved.get(thread);
    saved.delete(thread);
    return s;
  },
  keep(thread: ThreadId, s: Saved) {
    if (s.draft.text) saved.set(thread, s);
    else saved.delete(thread);
  },
};

// ── Drops ─────────────────────────────────────────────────────────────────

type DropTarget = (paths: Path[]) => void;
const targets = new Map<ThreadId, DropTarget>();
const over = new Set<ThreadId>();
const hoverListeners = new Set<() => void>();

export function registerDrop(thread: ThreadId, target: DropTarget): () => void {
  targets.set(thread, target);
  return () => {
    if (targets.get(thread) === target) targets.delete(thread);
  };
}

/** Files dropped anywhere on the chat go into its composer as chips. */
export function dropIntoComposer(thread: ThreadId, paths: Path[]) {
  setComposerDragOver(thread, false);
  if (paths.length) targets.get(thread)?.(paths);
}

/** Files are being dragged over the chat: its composer lights up to say where they'll land. */
export function setComposerDragOver(thread: ThreadId, on: boolean) {
  if (over.has(thread) === on) return;
  if (on) over.add(thread);
  else over.delete(thread);
  for (const l of [...hoverListeners]) l();
}

export function useDragOver(thread: ThreadId): boolean {
  return useSyncExternalStore(
    (l) => {
      hoverListeners.add(l);
      return () => hoverListeners.delete(l);
    },
    () => over.has(thread),
  );
}
