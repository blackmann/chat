// A diff pane's link to its file's language server (lsp.rs's `target` for
// diff sources): a new-side row is found in the server's copy through the
// lines that didn't change; a removed row has no place there, so F12 on it
// looks its word up by name, and the rest say the line can't be looked up.
import { useEffect, useMemo, useRef } from "react";
import type { Path } from "../ipc";
import { notice, pointer, showLocations } from "./floating";
import { lsp, type Place } from "./ipc";
import { goToPlace, navigable } from "./use-lsp";

/** A word in a diff row: which side's line (1-based) and where in it (UTF-16). */
export interface DiffAt {
  side: "old" | "new";
  line: number;
  character: number;
  word: string;
}

/** Where a server says the picked symbol is used, as new-side lines (1-based). */
export interface DiffHighlight {
  line: number;
  from: number;
  to: number;
  write: boolean;
}

export interface DiffLspProps {
  highlights: (at: DiffAt) => Promise<DiffHighlight[] | null>;
  definition: (at: DiffAt) => Promise<boolean>;
  onDefinition: (at: DiffAt) => void;
  onReferences: (at: DiffAt) => void;
  hover: (at: DiffAt) => Promise<string | null>;
}

const CANT = "This line can't be looked up";
/** No line of the server's copy: the backend then looks `word` up by name. */
const NOWHERE = { line: 4294967295, character: 0 };

/** Open `file` on its server while the diff shows; `now` is the diff's new side. */
export function useDiffLsp(file: Path | null, now: string | null): DiffLspProps | undefined {
  const text = useRef(now);
  text.current = now;
  useEffect(() => {
    if (!file) return;
    lsp.open(file).catch(() => {});
    return () => void lsp.close(file).catch(() => {});
  }, [file]);

  return useMemo(() => {
    if (!file) return undefined;
    /** The server's place for a new-side word; null when it has none. */
    const toServer = async (at: DiffAt) => {
      if (at.side !== "new" || text.current == null) return null;
      const map = await lsp.lineMap(file, text.current).catch(() => null);
      const line = map?.to_server[at.line - 1];
      return line == null ? null : { line, character: at.character };
    };
    const show = (kind: "definition" | "references", found: Place[], where: { x: number; y: number }) => {
      if (found.length === 0) return notice(kind === "definition" ? "No definition found" : "No references found", where);
      if (found.length === 1) return goToPlace(found[0], null);
      showLocations(`${found.length} ${kind === "definition" ? "definitions" : "references"}`, found, (p) => goToPlace(p, null), where);
    };
    const lookUp = async (kind: "definition" | "references", at: DiffAt) => {
      const where = { x: pointer.x, y: pointer.y };
      const place = await toServer(at);
      // A removed line's word is found by name; references need a place.
      if (!place && (kind === "references" || at.side !== "old")) {
        if (navigable(file)) return notice(CANT, where);
      }
      try {
        const found = kind === "definition" ? await lsp.definition(file, place ?? NOWHERE, place ? undefined : at.word) : await lsp.references(file, place ?? NOWHERE);
        show(kind, found, where);
      } catch (e) {
        notice(typeof e === "string" ? e : "No language server for this file", where);
      }
    };
    return {
      highlights: async (at) => {
        if (!navigable(file) || text.current == null) return null;
        const place = await toServer(at);
        if (!place) return null;
        const [found, map] = await Promise.all([lsp.highlights(file, place).catch(() => null), lsp.lineMap(file, text.current).catch(() => null)]);
        if (!found?.length || !map) return null;
        return found.flatMap((h) => {
          const line = map.from_server[h.from.line];
          // Only what's on one line the diff shows too.
          return line == null || h.to.line !== h.from.line ? [] : [{ line: line + 1, from: h.from.character, to: h.to.character, write: h.write }];
        });
      },
      definition: async (at) => navigable(file) && (at.side === "old" || !!(await toServer(at))),
      onDefinition: (at) => void lookUp("definition", at),
      onReferences: (at) => void lookUp("references", at),
      hover: async (at) => {
        if (!navigable(file)) return null;
        const place = await toServer(at);
        return place ? lsp.hover(file, place).catch(() => null) : null;
      },
    } satisfies DiffLspProps;
  }, [file]);
}
