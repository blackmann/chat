// The chrome's own passing state that commands reach for: the new-project
// popover, and the terminal's folder picker (asked for by time, so asking
// again while it shows is seen).
import { Store, useStore } from "../ipc";

export interface ChromeState {
  newProject: boolean;
  terminalAsk: number;
  /** Folders dropped on the rail's plus, or picked, for the new-project popover. */
  newFolders: string[];
  /** The ⌘ K launcher, open with what's typed first (`#`, `@`); `key` changes on each ask. */
  launcher: { prefix: string; key: number } | null;
  /** Go to File: bumped on each ask. */
  findFile: number;
}

export const chrome = new Store<ChromeState>({ newProject: false, terminalAsk: 0, newFolders: [], launcher: null, findFile: 0 });
export const useChrome = () => useStore(chrome);
export const setChrome = (patch: Partial<ChromeState>) => chrome.set({ ...chrome.get(), ...patch });
