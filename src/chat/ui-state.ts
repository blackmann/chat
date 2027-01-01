// What's opened or picked in transcripts (tool calls, thoughts, folded runs,
// the thought update hovered), kept for as long as the app runs so a row
// scrolled away and back, or a thread left and come back to, is as it was.
// Keys name a scope (a thread's id, or a subagent's) and the block.
import { useSyncExternalStore } from "react";

const open = new Set<string>();
const picks = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version++;
  for (const l of [...listeners]) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const isOpen = (key: string) => open.has(key);
export function toggle(key: string) {
  if (!open.delete(key)) open.add(key);
  changed();
}
export const pick = (key: string) => picks.get(key);
export function setPick(key: string, n: number) {
  if (picks.get(key) === n) return;
  picks.set(key, n);
  changed();
}

/** Whether `key` is open, re-rendering when it changes. */
export function useOpen(key: string): boolean {
  return useSyncExternalStore(subscribe, () => open.has(key));
}
export function usePick(key: string): number | undefined {
  return useSyncExternalStore(subscribe, () => picks.get(key));
}
/** A number that changes whenever anything here does, for plans built from it. */
export function useUiVersion(): number {
  return useSyncExternalStore(subscribe, () => version);
}
