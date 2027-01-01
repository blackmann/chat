// The rail's install button (the GPUI app's self_update.rs), shown when a
// project is Chat's own repository: it builds and installs Chat, then
// restarts into the new build, once running turns have ended and edits are
// saved. Its count is the commits since this build and those on the remote.
import { listen } from "@tauri-apps/api/event";
import { useEffect } from "react";
import { Icon, toast, Tooltip } from "../ui";
import { saveAllEdits } from "./edits";
import { update, useUpdate } from "./state";
import "./update.css";

export { registerEditsSaver, saveAllEdits, type EditsSaver } from "./edits";
export { useUpdate, updateStore, type UpdateView } from "./state";

const commits = (n: number) => `${n} commit${n === 1 ? "" : "s"}`;

/** Save the edits and restart into the new build, or say why not. */
async function restart() {
  if (!(await saveAllEdits())) {
    toast({ title: "Installed the new build", detail: "Save or close your unsaved files, then quit and reopen Chat to use it.", tone: "done" });
    return;
  }
  try {
    await update.relaunch();
  } catch (e) {
    toast({ title: "Installed, but couldn't restart", detail: String(e), tone: "failed" });
  }
}

async function install() {
  try {
    if ((await update.install()) === "waiting") toast({ title: "Installed the new build", detail: "Chat restarts once the last turn ends.", tone: "done" });
  } catch (e) {
    toast({ title: "Couldn't install Chat", detail: String(e), tone: "failed", duration: 0 });
  }
}

export interface InstallButtonProps {
  /** Its place in the rail's pill of buttons, as `.rail-button[data-cap]` takes it. */
  cap?: "top" | "middle" | "bottom" | "only";
}

/** Nothing unless a project is Chat's own repository (on the Mac). */
export function InstallButton({ cap = "top" }: InstallButtonProps) {
  const view = useUpdate();
  // The backend asks once the build is in and no turn is running.
  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    listen("update_restart", () => void restart()).then((fn) => (stopped ? fn() : (unlisten = fn)));
    // Coming forward, look again, as the Changes page does.
    const onFocus = () => void update.check().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => {
      stopped = true;
      unlisten?.();
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  if (!view.repo) return null;
  if (view.installing) {
    return (
      <Tooltip content="Building and installing…" side="right">
        <button type="button" className="rail-button install-button" data-cap={cap} data-lit aria-busy>
          <Icon name="loader-circle" size={15} className="install-spin" />
        </button>
      </Tooltip>
    );
  }
  const pending = view.restart_pending;
  let tip: string;
  if (pending) tip = "Installed: restarts once the last turn ends. Click to restart now";
  else {
    tip = view.new === 0 ? "Build, install and restart Chat" : `${commits(view.new)} since this build: build, install and restart Chat`;
    if (view.upstream > 0) tip += `\n${commits(view.upstream)} on the remote to pull first`;
  }
  const count = pending ? 0 : view.new + view.upstream;
  // A build waiting to restart into is blue, as lit rail buttons are; new commits are rose.
  const tone = pending ? "blue" : "rose";
  return (
    <Tooltip content={<span className="install-tip">{tip}</span>} side="right">
      <button type="button" className="rail-button install-button" data-cap={cap} data-tone={tone} data-lit={pending || view.new > 0 || undefined} onClick={() => void install()}>
        <Icon name="arrow-down" size={15} />
        {count > 0 && <span className="rail-count install-count">{count > 99 ? "99+" : count}</span>}
      </button>
    </Tooltip>
  );
}
