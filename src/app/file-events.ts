// Files the Files page threw away or moved, told to every window (file_ops.rs
// reached into pop-outs directly; here each window is its own page), and
// files dragged out of the interface to Finder or another app.
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { Path } from "../ipc";
import { cursorLines } from "./navigation";

const under = (path: Path, dir: Path) => path === dir || path.startsWith(dir + "/");
/** Where `path` is now that `from` went to `to`; null when it wasn't inside. */
export const movedTo = (path: Path, from: Path, to: Path) => (under(path, from) ? to + path.slice(from.length) : null);

/** `path` (maybe a folder) went to the Trash: windows showing it close. */
export const announceTrashed = (path: Path) => void emit("files_trashed", { path }).catch(() => {});
/** `from` is now `to`: windows showing it follow. */
export const announceMoved = (from: Path, to: Path) => void emit("files_moved", { from, to }).catch(() => {});

/** Cursor lines follow a move, so Back and F12 know where the caret is. */
export function moveCursorLines(from: Path, to: Path) {
  for (const [p, line] of [...cursorLines]) {
    const moved = movedTo(p, from, to);
    if (moved == null) continue;
    cursorLines.delete(p);
    cursorLines.set(moved, line);
  }
}

/**
 * Hand a drag that left the window to macOS, which draws it with each file's
 * icon and lets it go in Finder or any app, as a copy. False when it couldn't
 * start (not macOS, or no drag under way this instant): try on the next move.
 */
export const dragOut = (paths: Path[]) => invoke<boolean>("drag_out", { paths }).catch(() => false);

/**
 * A file's tab dragged out of the window (chrome.rs's on_drag): macOS's drag
 * of the file, to Finder, an app or another of Chat's windows. Let go where
 * nothing takes it, `tear` gets the screen point, for a window of its own
 * there (detached.rs's native_drag_ended). False when it couldn't start.
 */
export async function dragTabOut(path: Path, tear: ((at: [number, number]) => void) | null): Promise<boolean> {
  if (!tear) return dragOut([path]);
  const me = getCurrentWebview().label;
  // Listening before it starts: a quick drag may end first.
  const stop = await listen<{ webview: string; taken: boolean; at: [number, number] }>("drag_out_ended", ({ payload }) => {
    if (payload.webview !== me) return;
    stop();
    // Back over this window, on nothing that takes files, it stays put.
    const [x, y] = payload.at;
    if (!payload.taken && outside(x - screenX, y - screenY)) tear(payload.at);
  });
  const began = await invoke<boolean>("drag_out", { paths: [path], tear: true }).catch(() => false);
  if (!began) stop();
  return began;
}

/** Whether the pointer at (x, y) has left the window's interface. */
export const outside = (x: number, y: number) => x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight;
