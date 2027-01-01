// What the git views share, outside React: each watched checkout's reading
// (pushed by the backend, never polled), which operation runs where, the
// last failure per folder for the output tab, and the commit box's text.
import { listen } from "@tauri-apps/api/event";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { settingsStore, type Path } from "../ipc";
import { toast } from "../ui";
import { throwConfetti } from "./confetti";
import * as git from "./ipc";
import type { GitFailure, GitRead, GitTab, Operation, Snapshot } from "./types";

/** The name a folder's pushes come under, as the backend makes it: sha256, first 8 bytes. */
async function keyOf(folder: Path): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(folder));
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A watched checkout's reading, and who's looking. */
class Reading {
  value: GitRead | null = null;
  private listeners = new Set<() => void>();
  private stop?: () => void;
  constructor(private folder: Path) {}

  get = () => this.value;
  /** Some view watches it, so it's current. */
  get active() {
    return this.listeners.size > 0;
  }
  set(value: GitRead | null) {
    this.value = value;
    this.listeners.forEach((l) => l());
    anyChange();
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.stop = this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.stop?.();
        this.stop = undefined;
      }
    };
  };
  private start() {
    const folder = this.folder;
    let stopped = false;
    let unlisten: (() => void) | undefined;
    // Listen first, then watch, so no push falls between.
    keyOf(folder)
      .then((key) => listen<GitRead>(`git:${key}`, (e) => this.set(e.payload)))
      .then((fn) => {
        if (stopped) return fn();
        unlisten = fn;
        return git.watch(folder).then((read) => !stopped && this.set(read));
      })
      .catch((error) => !stopped && this.set({ folder, key: "", snapshot: null, error: String(error) }));
    return () => {
      stopped = true;
      unlisten?.();
      git.unwatch(folder).catch(() => {});
    };
  }
}

const reads = new Map<Path, Reading>();
const everyone = new Set<() => void>();
let readsVersion = 0;
function anyChange() {
  readsVersion++;
  everyone.forEach((l) => l());
}

/** A checkout's reading, watched while some view subscribes. */
export function readStore(folder: Path): Reading {
  let reading = reads.get(folder);
  if (!reading) reads.set(folder, (reading = new Reading(folder)));
  return reading;
}

const none = { subscribe: () => () => {}, get: () => null };
export function useRead(folder: Path | null): GitRead | null {
  const store = folder ? readStore(folder) : none;
  return useSyncExternalStore(store.subscribe, store.get);
}

/** The snapshot of whichever watched checkout holds `path`, the deepest first. */
export function snapshotFor(path: Path, except?: Path): Snapshot | null {
  let best: Snapshot | null = null;
  for (const [folder, reading] of reads) {
    if (folder === except || !reading.active) continue;
    const s = reading.get()?.snapshot;
    if (s && (path === s.root || path.startsWith(s.root + "/")) && (!best || s.root.length > best.root.length)) best = s;
  }
  return best;
}

/**
 * The snapshot of the repository `path` is in, as the views showing it keep
 * it read; with none showing it, its folder is watched here.
 */
export function useSnapshotFor(path: Path): Snapshot | null {
  useSyncExternalStore(
    (l) => {
      everyone.add(l);
      return () => everyone.delete(l);
    },
    () => readsVersion,
  );
  const dir = path.slice(0, path.lastIndexOf("/")) || path;
  // Its own watch isn't counted, or finding it would let it go.
  const found = snapshotFor(path, dir);
  const own = useRead(found ? null : dir);
  return found ?? own?.snapshot ?? null;
}

// ── A keyed store ───────────────────────────────────────────────────────────

function keyed<T>(fallback: T) {
  let map = new Map<string, T>();
  const listeners = new Set<() => void>();
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return {
    get: (key: string) => (map.has(key) ? map.get(key)! : fallback),
    set(key: string, value: T) {
      map = new Map(map);
      map.set(key, value);
      listeners.forEach((l) => l());
    },
    use: (key: string | null) => useSyncExternalStore(subscribe, () => (key !== null && map.has(key) ? map.get(key)! : fallback)),
  };
}

// ── Running operations ──────────────────────────────────────────────────────

/** What a busy button says it's doing. */
export type Running = "commit" | "push" | "pull" | "sync" | "fetch" | "undo" | "stash" | "branch" | "init" | "other";

const running = keyed<Running | null>(null);
export const useRunning = (folder: Path | null) => running.use(folder);
export const isBusy = (folder: Path) => running.get(folder) !== null;

function runningFor(op: Operation): Running {
  switch (op.kind) {
    case "commit":
    case "amend":
      return "commit";
    case "push":
    case "pull":
    case "sync":
    case "fetch":
      return op.kind;
    case "undo_commit":
      return "undo";
    case "stash":
    case "stash_pop":
    case "stash_apply":
    case "stash_drop":
      return "stash";
    case "switch":
    case "switch_remote":
    case "create_branch":
      return "branch";
    default:
      return "other";
  }
}

// ── Failures, for the output tab ────────────────────────────────────────────

export interface Failed extends GitFailure {
  at: Date;
}
const failures = keyed<Failed | null>(null);
export const useFailure = (folder: Path) => failures.use(folder);

/** Whoever shows the git views: where their tabs open. */
export interface GitHost {
  onOpen: (tab: GitTab) => void;
  /** Bring up the Changes page, as a stop on conflicts does. */
  onShowChanges?: () => void;
}

/** Keep what a failed Git command printed and say so in a toast. */
export function failed(folder: Path, failure: GitFailure, host: GitHost | null) {
  failures.set(folder, { ...failure, at: new Date() });
  const view = host ? [{ label: "View output", onSelect: () => host.onOpen({ kind: "git_output", root: folder }) }] : undefined;
  if (failure.conflicts > 0) {
    const n = failure.conflicts;
    toast({ title: `${failure.what} stopped on conflicts`, detail: `${n} file${n === 1 ? "" : "s"} to settle, listed under Changes`, tone: "failed", actions: view });
    host?.onShowChanges?.();
  } else {
    toast({ title: `${failure.what} failed`, detail: failure.summary ?? undefined, tone: "failed", actions: view });
  }
}

/** Anything a command rejected with, as a failure. */
export function asFailure(error: unknown, what: string): GitFailure {
  if (error && typeof error === "object" && "output" in error) return error as GitFailure;
  const output = String(error);
  return { what, output, summary: output.split("\n").find((l) => l.trim()) ?? null, conflicts: 0 };
}

// ── The commit box ──────────────────────────────────────────────────────────

/** The commit message being typed, by folder; it outlives the page. */
export const messages = keyed<string>("");
/** Amending the last commit, with the files to take out of it. */
export const amends = keyed<{ on: boolean; drop: string[] }>({ on: false, drop: [] });
/** A message being written by the agent, by folder. */
export const writingStore = keyed<boolean>(false);

/** The sync button, where confetti bursts from. */
export const confettiAnchor: { current: HTMLElement | null } = { current: null };

/** Run an operation in `folder`, one at a time there, reporting how it went. */
export async function run(folder: Path, op: Operation, host: GitHost | null): Promise<boolean> {
  if (isBusy(folder)) return false;
  const before = readStore(folder).get()?.snapshot ?? null;
  running.set(folder, runningFor(op));
  try {
    const done = await git.operate(folder, op);
    // The box clears only if it still says what was committed.
    if (op.kind === "commit" && messages.get(folder) === op.value) messages.set(folder, "");
    if (op.kind === "amend") {
      if (messages.get(folder) === op.value.message) messages.set(folder, "");
      amends.set(folder, { on: false, drop: [] });
    }
    if (op.kind === "undo_commit" && before?.last_commit) messages.set(folder, before.last_commit.message);
    if (op.kind === "push" || op.kind === "sync") celebrate();
    if (done.pull_request) {
      const pr = done.pull_request;
      toast({
        title: `Pushed ${pr.branch}`,
        tone: "done",
        actions: [{ label: pr.merge_request ? "Create merge request" : "Create pull request", onSelect: () => openUrl(pr.url) }],
      });
    }
    return true;
  } catch (error) {
    failed(folder, asFailure(error, op.kind), host);
    return false;
  } finally {
    running.set(folder, null);
  }
}

/** `git init` a folder, then read it. */
export async function initRepo(folder: Path, host: GitHost | null) {
  if (isBusy(folder)) return;
  running.set(folder, "init");
  try {
    await git.init(folder);
  } catch (error) {
    failed(folder, asFailure(error, "Init"), host);
  } finally {
    running.set(folder, null);
  }
}

/** Confetti as the settings ask: from the push button, over the window, or none. */
function celebrate() {
  const how = settingsStore.get()?.confetti ?? "button";
  if (how === "off") return;
  if (how === "window") return throwConfetti(null);
  const box = confettiAnchor.current?.getBoundingClientRect();
  throwConfetti(box && box.width ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: 400, y: 80 });
}

export async function openUrl(url: string) {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  openUrl(url).catch(() => window.open(url, "_blank"));
}

export async function copyText(text: string) {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  } catch {
    await navigator.clipboard?.writeText(text);
  }
}

/** The platform's name for the bin. */
export const TRASH = navigator.userAgent.includes("Windows") ? "Recycle Bin" : "Trash";

/** Several checkouts' readings at once, each watched while the view shows. */
export function useReads(folders: Path[]): (GitRead | null)[] {
  const key = folders.join("\n");
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stops = folders.map((f) => readStore(f).subscribe(listener));
      return () => stops.forEach((stop) => stop());
    },
    [key],
  );
  // A stable array while nothing changed, as useSyncExternalStore wants.
  const last = useRef<(GitRead | null)[]>([]);
  const get = () => {
    const now = folders.map((f) => readStore(f).get());
    if (now.length === last.current.length && now.every((r, i) => r === last.current[i])) return last.current;
    last.current = now;
    return now;
  };
  return useSyncExternalStore(subscribe, get);
}

/** A commit for the graph of a repository to show, as a link to one asks; taken once shown. */
export const commitToShow = keyed<string | null>(null);
