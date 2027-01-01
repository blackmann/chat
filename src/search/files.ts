// Finding files by name (⌘ ⇧ O), ranked as mentions.rs ranks them: the
// query's characters in order through the path, scored up for runs and for
// landing on the file's name; shallow and short paths first on a tie.
import type { Path } from "../ipc";

export interface FileCandidate {
  path: Path;
  /** The file's name. */
  label: string;
  /** Its folder, relative to the project; empty at the top. */
  detail: string;
  /** The lowercased path matched against, and where its name starts. */
  search: string;
  base: number;
  depth: number;
}

export function candidate(path: Path, rel: string): FileCandidate {
  const at = rel.lastIndexOf("/");
  const label = at < 0 ? rel : rel.slice(at + 1);
  return { path, label, detail: at < 0 ? "" : rel.slice(0, at), search: rel.toLowerCase(), base: rel.length - label.length, depth: rel.split("/").length - 1 };
}

/** How well `query` (lowercase, no spaces) matches; null when its characters aren't all there in order. */
export function scoreFile(query: string, item: FileCandidate): number | null {
  let score = 0;
  let last = -2;
  let from = 0;
  for (const q of query) {
    const i = item.search.indexOf(q, from);
    if (i < 0) return null;
    if (i === last + 1) score += 8;
    if (i >= item.base) score += 4;
    if (i === item.base) score += 12;
    last = i;
    from = i + q.length;
  }
  if (item.search.slice(item.base).startsWith(query)) score += 30;
  return score - Math.trunc(item.search.length / 8) - item.depth;
}

/** The files matching `query`, best first, at most `limit`. */
export function rankFiles(items: FileCandidate[], query: string, limit = 100): FileCandidate[] {
  const q = [...query.toLowerCase()].filter((c) => !/\s/.test(c)).join("");
  const ranked: [number, FileCandidate][] = [];
  for (const item of items) {
    const s = scoreFile(q, item);
    if (s != null) ranked.push([s, item]);
  }
  ranked.sort((a, b) => b[0] - a[0] || a[1].search.length - b[1].search.length);
  return ranked.slice(0, limit).map(([, c]) => c);
}
