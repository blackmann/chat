// The language servers' commands and pushes (src-tauri/src/lsp.rs). Places
// are 0-based lines and UTF-16 characters both ways, as the editor counts.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Store, useStore, type Path } from "../ipc";

export interface At {
  line: number;
  character: number;
}

export interface Span {
  start: At;
  end: At;
}

export type Status =
  | { kind: "installing" }
  | { kind: "starting" }
  | { kind: "ready" }
  | { kind: "not_found" }
  | { kind: "failed"; value: string }
  | { kind: "stopped" };

export interface ServerView {
  id: number;
  name: string;
  command: string;
  root: Path;
  folder: string;
  status: Status;
  busy: string | null;
  memory: number | null;
  note: string | null;
  hint: string | null;
  managed: boolean;
  /** Its log's key: `lsp_log:{log}` carries new lines. */
  log: string;
  documents: Path[];
}

/** A place a server pointed to, with its line's text. */
export interface Place {
  path: Path;
  range: Span;
  text: string;
}

export interface Highlight {
  from: At;
  to: At;
  write: boolean;
}

export interface LspSymbol {
  name: string;
  /** LSP's SymbolKind number. */
  kind: number;
  container: string | null;
  path: Path;
  range: Span;
}

export interface Symbols {
  symbols: LspSymbol[];
  /** Ready servers asked. */
  asked: number;
  /** Servers still starting or indexing: "rust-analyzer · Indexing 40%". */
  pending: string[];
  errors: string[];
}

export const lsp = {
  servers: () => invoke<ServerView[]>("lsp_servers"),
  /** A file opened in an editor; `text` is what it shows (else the disk's). */
  open: (path: Path, text?: string) => invoke<void>("lsp_open", { path, text: text ?? null }),
  change: (path: Path, text: string) => invoke<void>("lsp_change", { path, text }),
  close: (path: Path) => invoke<void>("lsp_close", { path }),
  navigable: (path: Path) => invoke<boolean>("lsp_navigable", { path }),
  /** How `text`'s lines (0-based) line up with the server's copy of `path`, both ways; null when no server has it. */
  lineMap: (path: Path, text: string) => invoke<{ to_server: (number | null)[]; from_server: (number | null)[] } | null>("lsp_line_map", { path, text }),
  /** Rejects with why it can't be looked up ("rust-analyzer starting…"). */
  definition: (path: Path, at: At, word?: string) => invoke<Place[]>("lsp_definition", { path, at, word: word ?? null }),
  references: (path: Path, at: At) => invoke<Place[]>("lsp_references", { path, at }),
  hover: (path: Path, at: At) => invoke<string | null>("lsp_hover", { path, at }),
  highlights: (path: Path, at: At) => invoke<Highlight[] | null>("lsp_highlights", { path, at }),
  workspaceSymbols: (roots: Path[], query: string) => invoke<Symbols>("lsp_workspace_symbols", { roots, query }),
  documentSymbols: (path: Path) => invoke<Symbols>("lsp_document_symbols", { path }),
  log: (name: string, root: Path) => invoke<{ key: string; lines: string[] }>("lsp_log", { name, root }),
  restart: (id: number) => invoke<void>("lsp_restart", { id }),
  stop: (id: number) => invoke<void>("lsp_stop", { id }),
  update: (id: number) => invoke<void>("lsp_update", { id }),
  restartAll: () => invoke<void>("lsp_restart_all"),
  stopAll: () => invoke<void>("lsp_stop_all"),
};

/** Every server, as pushed whenever one changes. */
export const serversStore = new Store<ServerView[]>([], (store) => {
  let stopped = false;
  let pushed = false;
  let unlisten: (() => void) | undefined;
  listen<ServerView[]>("lsp_servers", (e) => {
    pushed = true;
    store.set(e.payload);
  }).then((fn) => (stopped ? fn() : (unlisten = fn)));
  // What's there already, in case nothing changes for a while; a push is newer.
  lsp.servers().then((all) => !stopped && !pushed && store.set(all)).catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
});

export const useServers = () => useStore(serversStore);

/** The server reading `path`, if any. */
export const serverFor = (servers: ServerView[], path: Path) => servers.find((s) => s.documents.includes(path)) ?? null;
