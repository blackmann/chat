// Remote access's state, as src-tauri/src/remote.rs pushes it on `remote`,
// and the commands the popover sends back.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Store, useStore } from "../ipc";

export interface DeviceView {
  id: string;
  name: string;
  connected: boolean;
  direct: boolean;
  /** Ms since the epoch. */
  last_seen: number | null;
}

export interface PairingView {
  /** An SVG of the QR code. */
  qr: string;
  expires_at: number;
  request: { name: string; code: string } | null;
}

export interface RemoteView {
  enabled: boolean;
  starting: boolean;
  pair_when_ready: boolean;
  error: string | null;
  /** "Mac", "PC" or "computer". */
  computer: string;
  devices: DeviceView[];
  connected: number;
  pairing: PairingView | null;
}

const EMPTY: RemoteView = { enabled: false, starting: false, pair_when_ready: false, error: null, computer: "Mac", devices: [], connected: 0, pairing: null };

/** Filled on first use and kept current by the backend's pushes. */
export const remoteStore = new Store<RemoteView>(EMPTY, (store) => {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  listen<RemoteView>("remote", (e) => store.set(e.payload)).then((fn) => (stopped ? fn() : (unlisten = fn)));
  invoke<RemoteView>("remote_view").then((view) => store.set(view), () => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
});

export const useRemote = () => useStore(remoteStore);

export const remote = {
  setEnabled: (on: boolean) => invoke<void>("remote_set_enabled", { on }),
  pair: () => invoke<void>("remote_pair"),
  /** `all`: Cancel was chosen; else the popover closed, ending a pairing nobody joined yet. */
  cancelPairing: (all: boolean) => invoke<void>("remote_cancel_pairing", { all }),
  answerPairing: (accept: boolean) => invoke<void>("remote_answer_pairing", { accept }),
  removeDevice: (id: string) => invoke<void>("remote_remove_device", { id }),
};

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago". */
export function ago(ms: number, now = Date.now()): string {
  const secs = Math.max(0, Math.floor((now - ms) / 1000));
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
  const days = Math.floor(secs / 86400);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
