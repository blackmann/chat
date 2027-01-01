// Project search's results as drawn (project_search.rs): files in order of
// their folder and path, each a header row, then its lines, a gap row where
// lines are skipped between excerpts; files folded away show only their
// header. ↑ ↓ step through the match lines, wrapping at the ends.
import type { Path } from "../ipc";

export interface Query {
  text: string;
  case_sensitive: boolean;
  whole_word: boolean;
  regex: boolean;
  /** Globs, comma-separated, a path must match one of (when any are given). */
  include: string;
  /** Globs, comma-separated, a path must match none of. */
  exclude: string;
}

export interface SearchLine {
  /** 0-based. */
  number: number;
  text: string;
  /** Matches in `text`, in UTF-16. Empty for a line of context. */
  matches: [number, number][];
  /** The first match in the file's own line, in bytes; null for context. */
  first: [number, number] | null;
}

export interface FoundFile {
  root: number;
  path: Path;
  lines: SearchLine[];
  count: number;
}

export interface Summary {
  files: number;
  matches: number;
  limited: boolean;
}

export type Row = { kind: "header"; file: number } | { kind: "line"; file: number; line: number } | { kind: "gap" };

/** A picked match: its file, and the line's number in it. */
export interface Picked {
  path: Path;
  number: number;
}

export const sameQuery = (a: Query | null, b: Query | null) =>
  !!a && !!b && a.text === b.text && a.case_sensitive === b.case_sensitive && a.whole_word === b.whole_word && a.regex === b.regex && a.include === b.include && a.exclude === b.exclude;

/** Paths compared by their parts, as a path sorts: `a/b` before `a-b`. */
export function comparePaths(a: Path, b: Path): number {
  const x = a.split(/[\\/]/);
  const y = b.split(/[\\/]/);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return x.length - y.length;
}

const before = (a: FoundFile, b: FoundFile) => a.root - b.root || comparePaths(a.path, b.path);

/** `results` with `files` put in their places. */
export function insertSorted(results: FoundFile[], files: FoundFile[]): FoundFile[] {
  const out = results.slice();
  for (const file of files) {
    let lo = 0;
    let hi = out.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (before(out[mid], file) < 0) lo = mid + 1;
      else hi = mid;
    }
    out.splice(lo, 0, file);
  }
  return out;
}

/** The rows drawn, files in `collapsed` showing only their name. */
export function layout(results: FoundFile[], collapsed: ReadonlySet<Path>): Row[] {
  const rows: Row[] = [];
  results.forEach((file, f) => {
    rows.push({ kind: "header", file: f });
    if (collapsed.has(file.path)) return;
    let last: number | null = null;
    file.lines.forEach((line, l) => {
      if (last != null && line.number > last + 1) rows.push({ kind: "gap" });
      last = line.number;
      rows.push({ kind: "line", file: f, line: l });
    });
  });
  return rows;
}

/** Every match line, in order, as [file, line] places in the results. */
export function matchLines(results: FoundFile[]): [number, number][] {
  const out: [number, number][] = [];
  results.forEach((file, f) => file.lines.forEach((line, l) => line.first && out.push([f, l])));
  return out;
}

export function placeOf(results: FoundFile[], picked: Picked | null): [number, number] | null {
  if (!picked) return null;
  const f = results.findIndex((r) => r.path === picked.path);
  if (f < 0) return null;
  const l = results[f].lines.findIndex((line) => line.number === picked.number && line.first);
  return l < 0 ? null : [f, l];
}

/** The match after the picked one (or before), wrapping at the ends. */
export function step(results: FoundFile[], picked: Picked | null, forward: boolean): Picked | null {
  const all = matchLines(results);
  if (all.length === 0) return null;
  const n = all.length;
  const at = placeOf(results, picked);
  const i = at ? all.findIndex(([f, l]) => f === at[0] && l === at[1]) : -1;
  const next = i < 0 ? (forward ? 0 : n - 1) : forward ? (i + 1) % n : (i + n - 1) % n;
  const [f, l] = all[next];
  return { path: results[f].path, number: results[f].lines[l].number };
}

/** The first match, picked when nothing is yet. */
export function firstMatch(results: FoundFile[]): Picked | null {
  for (const file of results) {
    const line = file.lines.find((l) => l.first);
    if (line) return { path: file.path, number: line.number };
  }
  return null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "12 results in 3 files", or the capped version. */
export function statusText(total: number, files: number, limited: boolean): string {
  const text = `${plural(total, "result", "results")} in ${plural(files, "file", "files")}`;
  return limited ? `Showing the first ${text} — narrow the search to see the rest` : text;
}

/** What Replace All says it did. */
export function replacedText(replaced: number, files: number, skipped: number, failed: string | null): { title: string; detail: string | null } {
  const title = `Replaced ${plural(replaced, "match", "matches")} in ${plural(files, "file", "files")}`;
  const detail = failed ? `Couldn't write ${failed}` : skipped ? `${plural(skipped, "file", "files")} with unsaved edits left as they were.` : null;
  return { title, detail };
}

/** Byte `byte` of `line` in UTF-16 units: where the backend's byte offsets fall in the editor. */
export function byteToUtf16(line: string, byte: number): number {
  let bytes = 0;
  let i = 0;
  while (i < line.length && bytes < byte) {
    const code = line.codePointAt(i)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    i += code >= 0x10000 ? 2 : 1;
  }
  return i;
}

/** Cut `text` into runs at syntax spans and match ranges, for drawing. */
export function segments(length: number, spans: [number, number, string][], matches: [number, number][]): { from: number; to: number; cls: string | null; hit: boolean }[] {
  const cuts = new Set<number>([0, length]);
  for (const [a, b] of spans) cuts.add(Math.min(a, length)).add(Math.min(b, length));
  for (const [a, b] of matches) cuts.add(Math.min(a, length)).add(Math.min(b, length));
  const at = [...cuts].sort((a, b) => a - b);
  const out: { from: number; to: number; cls: string | null; hit: boolean }[] = [];
  for (let i = 0; i + 1 < at.length; i++) {
    const [from, to] = [at[i], at[i + 1]];
    if (from >= to) continue;
    const span = spans.find(([a, b]) => a <= from && to <= b);
    const hit = matches.some(([a, b]) => a <= from && to <= b);
    out.push({ from, to, cls: span ? span[2] : null, hit });
  }
  return out;
}

/** A match's place in a document, as offsets: `first` is bytes of line `line` (0-based). */
export function matchRange(text: string, line: number, first: [number, number]): { from: number; to: number } | null {
  let start = 0;
  for (let n = 0; n < line; n++) {
    const at = text.indexOf("\n", start);
    if (at < 0) return null;
    start = at + 1;
  }
  const end = text.indexOf("\n", start);
  const own = text.slice(start, end < 0 ? text.length : end).replace(/\r$/, "");
  return { from: start + byteToUtf16(own, first[0]), to: start + byteToUtf16(own, first[1]) };
}
