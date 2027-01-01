// One search per project, kept as it was left: what's typed, how it's
// matched, and what was found. Results stream in as `project_search:{id}`
// pushes tagged with the search's generation; a stale one is dropped.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Store, type Path, type ProjectId } from "../ipc";
import { firstMatch, insertSorted, sameQuery, type FoundFile, type Picked, type Query, type Summary } from "./model";

export interface Replaced {
  replaced: number;
  files: number;
  skipped: number;
  failed: string | null;
  written: Path[];
}

export interface FileItem {
  path: Path;
  /** As listed: relative to its folder, under the folder's name when the project has several. */
  rel: string;
}

export const searchIpc = {
  start: (project: ProjectId, roots: Path[], query: Query) => invoke<number>("project_search_start", { project, roots, query }),
  cancel: (project: ProjectId) => invoke<void>("project_search_cancel", { project }),
  replace: (roots: Path[], query: Query, withText: string, paths: Path[], dirty: Path[]) =>
    invoke<Replaced>("project_search_replace", { roots, query, with: withText, paths, dirty }),
  /** The project's files, from a list at most half a minute old unless `fresh`. */
  files: (roots: Path[], fresh = false) => invoke<FileItem[]>("find_files", { roots, fresh }),
};

export interface SearchState {
  query: string;
  replace: string;
  include: string;
  exclude: string;
  case_sensitive: boolean;
  whole_word: boolean;
  regex: boolean;
  showReplace: boolean;
  showFilters: boolean;
  /** The folders searched, in order: files sort by these first. */
  roots: Path[];
  results: FoundFile[];
  total: number;
  collapsed: ReadonlySet<Path>;
  /** What the results are for, once a search has started. */
  searched: Query | null;
  /** Set once the search is done. */
  summary: Summary | null;
  error: string | null;
  picked: Picked | null;
  /** Bumped to focus the query (and select it). */
  focus: number;
}

const blank = (): SearchState => ({
  query: "",
  replace: "",
  include: "",
  exclude: "",
  case_sensitive: false,
  whole_word: false,
  regex: false,
  showReplace: false,
  showFilters: false,
  roots: [],
  results: [],
  total: 0,
  collapsed: new Set(),
  searched: null,
  summary: null,
  error: null,
  picked: null,
  focus: 0,
});

interface Push {
  generation: number;
  files: FoundFile[];
  done: Summary | null;
  error: string | null;
}

interface Entry {
  store: Store<SearchState>;
  /** The generation asked for last; -1 while its start is on its way. */
  generation: number;
  /** Pushes that came before their start said its generation. */
  early: Push[];
  /** Counts starts, so one overtaken by the next can tell. */
  asks: number;
}

const entries = new Map<ProjectId, Entry>();

/** The project's search, made on first ask and listening from then on. */
export function searchOf(project: ProjectId): Entry {
  let entry = entries.get(project);
  if (entry) return entry;
  const made: Entry = { store: new Store(blank()), generation: 0, early: [], asks: 0 };
  entry = made;
  entries.set(project, made);
  // Kept listening: a search goes on while its tab is out of sight.
  void listen<Push>(`project_search:${project}`, (e) => take(made, e.payload));
  return made;
}

export const searchStore = (project: ProjectId) => searchOf(project).store;

function take(entry: Entry, push: Push) {
  if (entry.generation === -1) {
    entry.early.push(push);
    return;
  }
  if (push.generation !== entry.generation) return;
  const s = entry.store.get();
  let next = s;
  if (push.files.length) {
    const results = insertSorted(s.results, push.files);
    next = { ...next, results, total: s.total + push.files.reduce((n, f) => n + f.count, 0), picked: s.picked ?? firstMatch(results) };
  }
  if (push.done) next = { ...next, summary: push.done };
  if (push.error) next = { ...next, error: push.error, summary: next.summary };
  entry.store.set(next);
}

export function patch(project: ProjectId, change: Partial<SearchState>) {
  const store = searchStore(project);
  store.set({ ...store.get(), ...change });
}

export const queryOf = (s: SearchState): Query => ({
  text: s.query,
  case_sensitive: s.case_sensitive,
  whole_word: s.whole_word,
  regex: s.regex,
  include: s.include,
  exclude: s.exclude,
});

/**
 * Search for what's typed, unless that's what the results already show (or
 * `again`, to read the files anew). An invalid regex shows its error.
 */
export async function runSearch(project: ProjectId, roots: Path[], again = false) {
  const entry = searchOf(project);
  const s = entry.store.get();
  const query = queryOf(s);
  if (!again && sameQuery(s.searched, query) && !s.error) return;
  void searchIpc.cancel(project).catch(() => {});
  const ask = ++entry.asks;
  entry.generation = -1;
  entry.early = [];
  entry.store.set({ ...s, results: [], total: 0, picked: null, summary: null, error: null, roots, searched: query });
  if (!query.text) {
    entry.generation = 0;
    return;
  }
  try {
    const generation = await searchIpc.start(project, roots, query);
    // A later search started meanwhile: it's the one to show.
    if (entry.asks !== ask) return;
    entry.generation = generation;
    const early = entry.early;
    entry.early = [];
    for (const push of early) take(entry, push);
  } catch (e) {
    if (entry.asks !== ask) return;
    entry.generation = 0;
    entry.store.set({ ...entry.store.get(), error: String(e), summary: null });
  }
}

/** ⌘ ⇧ F: show the search focused and selected; a one-line selection becomes the query. */
export function openProjectSearch(project: ProjectId, seed?: string | null) {
  const s = searchStore(project).get();
  const text = seed && !seed.includes("\n") ? seed : null;
  patch(project, { focus: s.focus + 1, ...(text ? { query: text } : {}) });
}

/** The tab's label: "Search", and what's typed, cut to 40 characters. */
export function searchTabName(project: ProjectId): [string, string] {
  const entry = entries.get(project);
  return ["Search", [...(entry?.store.get().query ?? "")].slice(0, 40).join("")];
}
