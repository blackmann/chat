// The backend's composer commands (src-tauri/src/mentions.rs), and the
// project index they feed, cached as the GPUI app cached it.
import { invoke } from "@tauri-apps/api/core";
import type { Path, ProjectId, ThreadId } from "../ipc/types";
import { prepare, type Candidate, type Indexed } from "./fuzzy";

/** A dropped or pasted path as its chip needs it. */
export interface Dropped {
  name: string;
  path: Path;
  dir: boolean;
  sent: string;
  image: Path | null;
}

export type Pasted = { kind: "files"; files: Dropped[] } | { kind: "image"; path: Path };

export const mentionIndex = (project: ProjectId) => invoke<Candidate[]>("mention_index", { project });
export const mentionPaths = (project: ProjectId | null, paths: Path[]) => invoke<Dropped[]>("mention_paths", { project, paths });
/** Finder files or a picture on the clipboard, unless `text` beside them is what was meant. */
export const pasteAttachments = (project: ProjectId | null, text: string | null) => invoke<Pasted | null>("paste_attachments", { project, text });
export const storePastedImage = (data: string, mime: string) => invoke<Path | null>("store_pasted_image", { data, mime });
export const settingDefaults = (thread: ThreadId) => invoke<[string, string][]>("setting_defaults", { thread });

/** How long an index is trusted before it's built again. */
const STALE = 30_000;

interface Cached {
  items: Indexed[] | null;
  built: number;
  building: Promise<void> | null;
  listeners: Set<() => void>;
}

const indexes = new Map<ProjectId, Cached>();

function entry(project: ProjectId): Cached {
  let cached = indexes.get(project);
  if (!cached) indexes.set(project, (cached = { items: null, built: 0, building: null, listeners: new Set() }));
  return cached;
}

/** The project's index as it is (null until the first is built), building a fresh one when it's stale. */
export function projectIndex(project: ProjectId): Indexed[] | null {
  const cached = entry(project);
  if (!cached.building && Date.now() - cached.built > STALE) {
    cached.building = mentionIndex(project)
      .then((items) => {
        cached.items = prepare(items);
        cached.built = Date.now();
      })
      .catch(() => {
        cached.built = Date.now();
        cached.items ??= [];
      })
      .finally(() => {
        cached.building = null;
        for (const l of [...cached.listeners]) l();
      });
  }
  return cached.items;
}

/** The index as it is, without building one. */
export const peekIndex = (project: ProjectId): Indexed[] | null => indexes.get(project)?.items ?? null;

export function onIndex(project: ProjectId, listener: () => void): () => void {
  const cached = entry(project);
  cached.listeners.add(listener);
  return () => cached.listeners.delete(listener);
}

/** Text copied beside an image worth pasting in its place: several words or lines, rather than a lone address (pasteboard.rs). */
export function prefersText(text: string): boolean {
  const t = text.trim();
  return !!t && !(!t.includes("\n") && !/\s/.test(t) && t.includes("://"));
}
