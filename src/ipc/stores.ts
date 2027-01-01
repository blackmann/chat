// Small external stores over the backend's events, with React hooks
// (useSyncExternalStore). A store starts listening when its first view
// subscribes and stops with its last, so a window only hears about what it
// shows. The backend pushes every change; nothing here polls.
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useSyncExternalStore } from "react";
import * as commands from "./commands";
import type {
  AgentLimits,
  Block,
  Bootstrap,
  Events,
  ProjectId,
  ProjectView,
  Settings,
  ThreadId,
  ThreadList,
  ThreadMeta,
  ThreadPatch,
  ThreadSummary,
  WorkingEntry,
} from "./types";

type Listener = () => void;

/** A value views can read and subscribe to. */
export class Store<T> {
  private listeners = new Set<Listener>();

  constructor(
    private value: T,
    /** Runs when the first view subscribes; what it returns runs after the last leaves. */
    private start?: (store: Store<T>) => () => void,
  ) {}

  private stop?: () => void;

  get = () => this.value;

  set = (value: T) => {
    if (Object.is(value, this.value)) return;
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  };

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1 && this.start) this.stop = this.start(this);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.stop) {
        this.stop();
        this.stop = undefined;
      }
    };
  };
}

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get);
}

/** Listen to a backend event by name; the returned function stops. Safe to
 *  call before the listener is registered. */
export function on<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): () => void {
  return listenTo(event, handler as (payload: unknown) => void);
}

/** Listen to events sent to this window alone (the menu, notification clicks). */
export function onWindow<K extends "menu" | "notify_clicked" | "popout_add" | "popout_take" | "popout_attach" | "popouts" | "popout_open">(event: K, handler: (payload: Events[K]) => void): () => void {
  let unlisten: UnlistenFn | undefined;
  let stopped = false;
  // The interface is a child webview of its window; the backend emits to the window's label.
  getCurrentWindow()
    .listen<Events[K]>(event, (e) => handler(e.payload))
    .then((fn) => (stopped ? fn() : (unlisten = fn)));
  return () => {
    stopped = true;
    unlisten?.();
  };
}

function listenTo(event: string, handler: (payload: unknown) => void): () => void {
  let unlisten: UnlistenFn | undefined;
  let stopped = false;
  listen(event, (e) => handler(e.payload)).then((fn) => (stopped ? fn() : (unlisten = fn)));
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** A store filled by `load` and kept current by `event`. */
function pushed<T>(initial: T, event: string, load: () => Promise<T>) {
  let seeded = false;
  const store: Store<T> = new Store(initial, (store) => {
    const stop = listenTo(event, (payload) => {
      seeded = true;
      store.set(payload as T);
    });
    if (!seeded) load().then((value) => !seeded && store.set(value)).catch(() => {});
    return stop;
  });
  return {
    store,
    seed(value: T) {
      seeded = true;
      store.set(value);
    },
  };
}

// ── App-wide state ──────────────────────────────────────────────────────────

const projectsState = pushed<ProjectView[]>([], "projects", commands.projects);
const settingsState = pushed<Settings | null>(null, "settings", commands.getSettings);
const limitsState = pushed<AgentLimits[]>([], "limits", commands.limits);
const workingState = pushed<WorkingEntry[]>([], "working", commands.working);

export const projectsStore = projectsState.store;
export const settingsStore = settingsState.store;
export const limitsStore = limitsState.store;
export const workingStore = workingState.store;

/** The window's first call: seeds the stores, says where to open. */
export async function boot(): Promise<Bootstrap> {
  const b = await commands.bootstrap();
  projectsState.seed(b.projects);
  settingsState.seed(b.settings);
  limitsState.seed(b.limits);
  workingState.seed(b.working);
  return b;
}

export const useProjects = () => useStore(projectsStore);
export const useSettings = () => useStore(settingsStore);
export const useLimits = () => useStore(limitsStore);
export const useWorking = () => useStore(workingStore);

// ── A project's threads ─────────────────────────────────────────────────────

const lists = new Map<ProjectId, Store<ThreadSummary[] | null>>();

/** A project's threads in display order, null until they arrive. */
export function threadsStore(project: ProjectId): Store<ThreadSummary[] | null> {
  let store = lists.get(project);
  if (!store) {
    store = new Store<ThreadSummary[] | null>(null, (store) => {
      let pushed = false;
      const stop = listenTo(`threads:${project}`, (payload) => {
        pushed = true;
        store.set((payload as ThreadList).threads);
      });
      commands
        .threads(project)
        .then((threads) => !pushed && store.set(threads))
        .catch(() => {});
      return stop;
    });
    lists.set(project, store);
  }
  return store;
}

const none = new Store<ThreadSummary[] | null>(null);
export const useThreads = (project: ProjectId | null) => useStore(project == null ? none : threadsStore(project));

// ── One thread, followed ────────────────────────────────────────────────────

export interface ThreadView {
  meta: ThreadMeta;
  blocks: Block[];
}

/** Apply a patch to what a view holds. */
export function applyPatch(view: ThreadView, patch: ThreadPatch): ThreadView {
  const blocks = view.blocks.slice(0, patch.len);
  for (const { index, block } of patch.blocks) blocks[index] = block;
  return { meta: patch.meta ?? view.meta, blocks };
}

const followed = new Map<ThreadId, Store<ThreadView | null>>();

/** A thread's details and blocks, null until its snapshot arrives. Followed
 *  (`watch_thread`) while any view subscribes. */
export function threadStore(id: ThreadId): Store<ThreadView | null> {
  let store = followed.get(id);
  if (!store) {
    store = new Store<ThreadView | null>(null, (store) => {
      // Followed again after its last view left (React's strict mode does this): it's the thread's store again.
      if (!followed.has(id)) followed.set(id, store);
      let seq = -1;
      // Patches that arrive before the snapshot wait for it.
      let early: ThreadPatch[] = [];
      let live = true;
      const stop = listenTo(`thread:${id}`, (payload) => {
        const patch = payload as ThreadPatch;
        const view = store.get();
        if (seq < 0 || !view) {
          early.push(patch);
        } else if (patch.seq > seq) {
          seq = patch.seq;
          store.set(applyPatch(view, patch));
        }
      });
      commands
        .watchThread(id)
        .then((snapshot) => {
          if (!live) {
            commands.unwatchThread(id).catch(() => {});
            return;
          }
          let view: ThreadView = { meta: snapshot.meta, blocks: snapshot.blocks };
          seq = snapshot.seq;
          for (const patch of early.sort((a, b) => a.seq - b.seq)) {
            if (patch.seq > seq) {
              view = applyPatch(view, patch);
              seq = patch.seq;
            }
          }
          early = [];
          store.set(view);
        })
        .catch(() => {});
      return () => {
        live = false;
        stop();
        // Watched only once the snapshot came; an early leave unwatches there.
        if (seq >= 0) commands.unwatchThread(id).catch(() => {});
        // Only its own entry: a newer store may be there already.
        if (followed.get(id) === store) followed.delete(id);
        store.set(null);
      };
    });
    followed.set(id, store);
  }
  return store;
}

const noThread = new Store<ThreadView | null>(null);
export const useThread = (id: ThreadId | null) => useStore(id == null ? noThread : threadStore(id));
