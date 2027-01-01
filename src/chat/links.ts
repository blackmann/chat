// Clicking a link in a transcript (transcript.rs's `link_opener`): web links
// go to the browser, canvases and threads open in the app, paths to the
// project's files (agents write `src/x.rs`, `src/x.rs:12` or `file:///…`),
// found by the backend as the old app found them. ⌘-click shows a path in
// Finder instead.
import { invoke } from "@tauri-apps/api/core";
import type { LinkTarget } from "../markdown";
import type { Path, ProjectId, ThreadId } from "../ipc";

/** Where a link's file is, as `resolve_link` says. */
export interface LinkFile {
  path: Path;
  lines: [number, number] | null;
  exists: boolean;
  file: boolean;
}

export const resolveLink = (thread: ThreadId | null, project: ProjectId | null, url: string) =>
  invoke<LinkFile | null>("resolve_link", { thread, project, url });
export const pathsAreFiles = (paths: Path[]) => invoke<boolean[]>("paths_are_files", { paths });
/** Whether `path` is a file, and whether a Git repository holds it. */
export const diffTarget = (path: Path) => invoke<[boolean, boolean]>("diff_target", { path });

export type LinkAction =
  | { kind: "external"; url: string }
  | { kind: "thread"; row: number }
  | { kind: "canvas"; folder: string }
  | { kind: "open"; path: Path; lines: [number, number] | null }
  | { kind: "reveal"; path: Path }
  | { kind: "none" };

/** Whether a link needs the backend to say where its file is. */
export const needsFile = (target: LinkTarget) => target.kind === "file" || target.kind === "other";

/** What a click on a link does, given where its file is (when it's a path) and whether ⌘ was down. */
export function linkAction(href: string, target: LinkTarget, file: LinkFile | null, secondary: boolean): LinkAction {
  switch (target.kind) {
    case "web":
      return { kind: "external", url: target.url };
    case "canvas":
      return { kind: "canvas", folder: target.folder };
    case "thread":
      return { kind: "thread", row: target.id };
    case "chip":
      return { kind: "none" };
  }
  if (file && secondary && file.exists) return { kind: "reveal", path: file.path };
  if (file?.file) return { kind: "open", path: file.path, lines: file.lines };
  if (file?.exists) return { kind: "reveal", path: file.path };
  // Some other app's scheme, such as `vscode://` or `zed://`.
  if (href.includes("://")) return { kind: "external", url: href };
  return { kind: "none" };
}
