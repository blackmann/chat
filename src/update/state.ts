// The install button's state, as src-tauri/src/self_update.rs pushes it on
// `update`, and the commands it sends back.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Store, useStore } from "../ipc";

export interface UpdateView {
  /** Chat's own repository among the projects; none, no button. */
  repo: string | null;
  /** Commits checked out since this build was made. */
  new: number;
  /** Commits on the remote not yet pulled. */
  upstream: number;
  installing: boolean;
  /** Installed, restarting once the last turn ends. */
  restart_pending: boolean;
}

export type Installed = "restarting" | "waiting" | "busy" | "nothing";

const EMPTY: UpdateView = { repo: null, new: 0, upstream: 0, installing: false, restart_pending: false };

export const updateStore = new Store<UpdateView>(EMPTY, (store) => {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  listen<UpdateView>("update", (e) => store.set(e.payload)).then((fn) => (stopped ? fn() : (unlisten = fn)));
  invoke<UpdateView>("update_view").then((view) => store.set(view), () => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
});

export const useUpdate = () => useStore(updateStore);

export const update = {
  check: () => invoke<void>("update_check"),
  /** Rejects with the end of the install script's output. */
  install: () => invoke<Installed>("update_install"),
  relaunch: () => invoke<void>("update_relaunch"),
};
