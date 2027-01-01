// A file editor's link to its language server: the file is opened on the
// server while the editor shows it, its text sent as it changes, and the
// editor's hooks (highlights, ⌘-hover, F12, ⇧F12, hover cards) answered by it.
import { useEffect, useMemo, useRef } from "react";
import type { Path } from "../ipc";
import type { Position, SymbolHighlight } from "../editor";
import { notice, pointer, showLocations } from "./floating";
import { lsp, serverFor, serversStore, type Place } from "./ipc";
import { jump } from "./navigation";
import { badge } from "./status";

/** How long typing rests before the server hears the text. */
const CHANGE_DELAY = 150;

/** What `useLsp` gives a `CodeEditor`, spread onto it. */
export interface LspEditorProps {
  highlights: (pos: Position) => Promise<SymbolHighlight[] | null>;
  definition: (pos: Position) => Promise<boolean>;
  onDefinition: (pos: Position) => void;
  onReferences: (pos: Position) => void;
  hover: (pos: Position) => Promise<string | null>;
}

const at = (pos: Position) => ({ line: pos.line, character: pos.character });

/** Whether a ready server reads `path`, from what's been pushed. */
export function navigable(path: Path): boolean {
  const server = serverFor(serversStore.get(), path);
  return !!server && server.status.kind === "ready";
}

/** Why `path` can't be looked up, as the notice says it. */
function whyNot(path: Path): string {
  const server = serverFor(serversStore.get(), path);
  return server ? badge(server).text : "No language server for this file";
}

/** Go to `place`, coming back to `from`. */
export function goToPlace(place: Place, from: { path: Path; line: number } | null) {
  jump({ path: place.path, line: place.range.start.line, character: place.range.start.character }, from ? { path: from.path, line: from.line } : undefined);
}

/**
 * Look up the symbol at `pos`: go straight to the one place found, or list
 * them by the pointer. Nothing found, or no server, says so there.
 */
export async function look(kind: "definition" | "references", path: Path, pos: Position) {
  const where = { x: pointer.x, y: pointer.y };
  let found: Place[];
  try {
    found = kind === "definition" ? await lsp.definition(path, at(pos)) : await lsp.references(path, at(pos));
  } catch (e) {
    notice(typeof e === "string" ? e : whyNot(path), where);
    return;
  }
  const from = { path, line: pos.line };
  if (found.length === 0) return notice(kind === "definition" ? "No definition found" : "No references found", where);
  if (found.length === 1) return goToPlace(found[0], from);
  showLocations(`${found.length} ${kind === "definition" ? "definitions" : "references"}`, found, (p) => goToPlace(p, from), where);
}

/**
 * Open `path` on its server while the editor shows it, keep the server's copy
 * in step with `text`, and answer the editor's questions through it. Spread
 * the result onto `CodeEditor`. `path` null (a file too large, an image)
 * does nothing.
 */
export function useLsp(path: Path | null, text: string | null): LspEditorProps {
  const latest = useRef(text);
  latest.current = text;
  const sent = useRef<string | null>(null);

  useEffect(() => {
    if (!path) return;
    sent.current = latest.current;
    lsp.open(path, latest.current ?? undefined).catch(() => {});
    return () => {
      lsp.close(path).catch(() => {});
    };
  }, [path]);

  useEffect(() => {
    if (!path || text == null || text === sent.current) return;
    const t = window.setTimeout(() => {
      sent.current = text;
      lsp.change(path, text).catch(() => {});
    }, CHANGE_DELAY);
    return () => window.clearTimeout(t);
  }, [path, text]);

  return useMemo(() => {
    const p = path ?? "";
    // What's typed reaches the server before it's asked about.
    const flush = () => {
      if (path && latest.current != null && latest.current !== sent.current) {
        sent.current = latest.current;
        return lsp.change(path, latest.current).catch(() => {});
      }
    };
    return {
      highlights: async (pos) => {
        if (!path || !navigable(path)) return null;
        await flush();
        const found = await lsp.highlights(p, at(pos)).catch(() => null);
        return found?.length ? found.map((h) => ({ from: h.from, to: h.to, write: h.write })) : null;
      },
      definition: async () => !!path && navigable(path),
      onDefinition: (pos) => {
        if (!path) return;
        void Promise.resolve(flush()).then(() => look("definition", p, pos));
      },
      onReferences: (pos) => {
        if (!path) return;
        void Promise.resolve(flush()).then(() => look("references", p, pos));
      },
      hover: async (pos) => {
        if (!path || !navigable(path)) return null;
        await flush();
        return lsp.hover(p, at(pos)).catch(() => null);
      },
    } satisfies LspEditorProps;
  }, [path]);
}
