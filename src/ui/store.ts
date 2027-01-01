import { useSyncExternalStore } from "react";

/** A little list outside React, for what's shown from anywhere: toasts and dialogs. */
export function listStore<T>() {
  let items: T[] = [];
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  return {
    get: () => items,
    set(next: T[]) {
      items = next;
      listeners.forEach((listener) => listener());
    },
    use: () => useSyncExternalStore(subscribe, () => items),
  };
}
