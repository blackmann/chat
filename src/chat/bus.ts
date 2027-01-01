// How the chat view and a thread's composer talk without holding each other:
// the composer registers itself per thread and publishes its draft; the chat
// puts chips in it (comments), focuses it, and reads what's typed (the empty
// thread's Mac presses those keys; quotes stay marked while their chip is in
// the draft). Calls made before the composer is up wait for it.
import { useSyncExternalStore } from "react";
import type { Chip, Draft, ThreadId } from "../ipc";

export interface ComposerHandle {
  /** Put `chip` where the caret is, with a space after it. */
  insertChip(chip: Chip): void;
  focus(): void;
  /** Replace what's typed (chips go with it). */
  setText(text: string): void;
  /** Type `text` at the caret, as if typed; optional. */
  insertText?(text: string): void;
  /** Swap the chip that sends what `old` sends for `next`, or take it out (`null`); optional. */
  replaceChip?(old: Chip, next: Chip | null): void;
  /** Send what's written, as the send button does; optional. */
  submit?(): void;
}

type Op = (handle: ComposerHandle) => void;

const handles = new Map<ThreadId, ComposerHandle>();
const waiting = new Map<ThreadId, Op[]>();
const drafts = new Map<ThreadId, Draft>();
const listeners = new Map<ThreadId, Set<() => void>>();
const EMPTY: Draft = { text: "", chips: [] };

function run(thread: ThreadId, op: Op) {
  const handle = handles.get(thread);
  if (handle) op(handle);
  else waiting.set(thread, [...(waiting.get(thread) ?? []), op]);
}

export const composerBus = {
  /** The composer for `thread` is up; the returned function is for when it goes. */
  register(thread: ThreadId, handle: ComposerHandle): () => void {
    handles.set(thread, handle);
    const ops = waiting.get(thread) ?? [];
    waiting.delete(thread);
    for (const op of ops) op(handle);
    return () => {
      if (handles.get(thread) === handle) handles.delete(thread);
    };
  },
  insertChip(thread: ThreadId, chip: Chip) {
    run(thread, (h) => h.insertChip(chip));
  },
  focus(thread: ThreadId) {
    run(thread, (h) => h.focus());
  },
  setText(thread: ThreadId, text: string) {
    run(thread, (h) => h.setText(text));
  },
  /** Type into the composer: its own insertText, else focus only. */
  type(thread: ThreadId, text: string) {
    run(thread, (h) => {
      h.focus();
      h.insertText?.(text);
    });
  },
  /** A chip changed where it came from (a page's annotation edited or taken out). */
  replaceChip(thread: ThreadId, old: Chip, next: Chip | null) {
    run(thread, (h) => h.replaceChip?.(old, next));
  },
  submit(thread: ThreadId) {
    run(thread, (h) => h.submit?.());
  },
  /** Whether a composer for `thread` is up. */
  has(thread: ThreadId) {
    return handles.has(thread);
  },
  /** The composer says what its draft is now. */
  publish(thread: ThreadId, draft: Draft) {
    const now = drafts.get(thread);
    if (now && now.text === draft.text && now.chips.length === draft.chips.length && now.chips.every((c, i) => c === draft.chips[i])) return;
    drafts.set(thread, draft);
    for (const listener of listeners.get(thread) ?? []) listener();
  },
  draft(thread: ThreadId): Draft {
    return drafts.get(thread) ?? EMPTY;
  },
  subscribe(thread: ThreadId, listener: () => void): () => void {
    let set = listeners.get(thread);
    if (!set) listeners.set(thread, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  },
};

/** The thread's draft as the composer last published it. */
export function useDraft(thread: ThreadId): Draft {
  return useSyncExternalStore(
    (listener) => composerBus.subscribe(thread, listener),
    () => composerBus.draft(thread),
  );
}
