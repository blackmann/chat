// Files the Files page threw away or moved, told to every window (file_ops.rs
// reached into pop-outs directly; here each window is its own page), and
// files dragged out of the interface to Finder or another app.
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import type { Path } from "../ipc";
import { dropEdits, moveEdits, saveAllBuffers } from "./file-tab";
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
 * A pop-out's file: thrown away, the window closes, its edits dropped first
 * so nothing writes it back; moved, it shows the file where it went, edits
 * and all (saved there when saving isn't left to ⌘ S).
 */
export function useFollowFile(file: Path | null, follow: (path: Path) => void, autoSave: boolean) {
  useEffect(() => {
    if (!file) return;
    const stops = [
      listen<{ path: Path }>("files_trashed", ({ payload }) => {
        if (!under(file, payload.path)) return;
        dropEdits(payload.path);
        void getCurrentWindow().close();
      }),
      listen<{ from: Path; to: Path }>("files_moved", ({ payload }) => {
        const moved = movedTo(file, payload.from, payload.to);
        if (moved == null) return;
        moveEdits(payload.from, payload.to);
        moveCursorLines(payload.from, payload.to);
        follow(moved);
        if (autoSave) void saveAllBuffers(payload.to);
      }),
    ];
    return () => stops.forEach((s) => s.then((stop) => stop()).catch(() => {}));
  }, [file, autoSave]);
}

/**
 * Hand a drag that left the window to macOS, which draws it with each file's
 * icon and lets it go in Finder or any app, as a copy. False when it couldn't
 * start (not macOS, or no drag under way this instant): try on the next move.
 */
export const dragOut = (paths: Path[]) => invoke<boolean>("drag_out", { paths }).catch(() => false);

/** Whether the pointer at (x, y) has left the window's interface. */
export const outside = (x: number, y: number) => x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight;
