import { diff } from "@codemirror/merge";

/*
 * Line diffs, as the GPUI app drew them: a unified diff cut into hunks with
 * three lines of context (for diff tabs), and the runs of lines that differ
 * from HEAD (for an open file's change bars). Pure, so tested alone.
 */

/** Unchanged lines kept around each change in a diff. */
export const CONTEXT = 3;

/** A text's lines as `str::lines` reads them: no endings, no empty line after a final newline. */
export function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

type Op = { kind: "eq" | "del" | "add"; old: number | null; new: number | null; text: string };

/** A run of changed lines: `old` and `new` are 0-based, end-exclusive line ranges. */
export interface Hunk {
  old: { from: number; to: number };
  new: { from: number; to: number };
}

/**
 * Lines diffed as characters: each distinct line gets its own code unit, so
 * CodeMirror's character diff does the line diff. Past the 63k distinct lines
 * a code unit holds, it gives up (null), as a large file would anyway.
 */
function lineChanges(a: readonly string[], b: readonly string[]) {
  const ids = new Map<string, string>();
  let next = 0x100;
  const encode = (lines: readonly string[]) => {
    let out = "";
    for (const line of lines) {
      let id = ids.get(line);
      if (id === undefined) {
        // Surrogates would pair up and stop being one unit each.
        if (next === 0xd800) next = 0xe000;
        if (next > 0xffff) return null;
        id = String.fromCharCode(next++);
        ids.set(line, id);
      }
      out += id;
    }
    return out;
  };
  const left = encode(a);
  const right = encode(b);
  if (left === null || right === null) return null;
  return diff(left, right, { scanLimit: 1e9 });
}

/** Every line of both sides in order: equal lines once, and each change's removals before its additions. */
function ops(a: readonly string[], b: readonly string[]): Op[] | null {
  const changes = lineChanges(a, b);
  if (!changes) return null;
  const out: Op[] = [];
  let i = 0;
  let j = 0;
  const equalUntil = (to: number) => {
    for (; i < to; i++, j++) out.push({ kind: "eq", old: i, new: j, text: b[j] });
  };
  for (const change of changes) {
    equalUntil(change.fromA);
    for (; i < change.toA; i++) out.push({ kind: "del", old: i, new: null, text: a[i] });
    for (; j < change.toB; j++) out.push({ kind: "add", old: null, new: j, text: b[j] });
  }
  equalUntil(a.length);
  return out;
}

/** The runs of lines that differ between two texts, as a file's change bars see them. */
export function lineHunks(old: string, now: string): Hunk[] {
  const changes = lineChanges(splitLines(old), splitLines(now));
  return (changes ?? []).map((c) => ({ old: { from: c.fromA, to: c.toA }, new: { from: c.fromB, to: c.toB } }));
}

export type Mark = "added" | "modified" | "removed-above" | "removed-below";

/** Per-line marks for `now` against `old`, as an editor's gutter shows them. */
export function lineMarks(old: string, now: string): (Mark | null)[] {
  const count = splitLines(now).length;
  const marks: (Mark | null)[] = new Array(count).fill(null);
  for (const hunk of lineHunks(old, now)) {
    const { from, to } = hunk.new;
    if (from < to) {
      const mark: Mark = hunk.old.from === hunk.old.to ? "added" : "modified";
      for (let n = from; n < Math.min(to, count); n++) marks[n] = mark;
    } else if (from < count) {
      marks[from] ??= "removed-above";
    } else if (count > 0) {
      marks[count - 1] ??= "removed-below";
    }
  }
  return marks;
}

/** Whether hunk `h` marks line `line` of a text `count` lines long: its lines, or where its removal shows. */
export function hunkMarks(h: Hunk, line: number, count: number): boolean {
  if (line >= h.new.from && line < h.new.to) return true;
  return h.new.from === h.new.to && (h.new.from === line || (h.new.from === count && line + 1 === count));
}

export type RowKind = "hunk" | "context" | "add" | "del";

/** A row of a unified diff. Line numbers are 1-based. */
export interface DiffRow {
  kind: RowKind;
  old: number | null;
  new: number | null;
  text: string;
}

/** What the bar beside a run of changed rows says of it. */
export type Bar = "added" | "removed" | "replaced";

export interface DiffModel {
  rows: DiffRow[];
  /** Each changed row's bar: one per run, replaced when the run holds both. */
  bars: (Bar | null)[];
  adds: number;
  dels: number;
}

/** A unified diff of two texts, hunk by hunk, each led by an `@@` row. Null when too large to diff. */
export function diffRows(old: string, now: string, context = CONTEXT): DiffModel | null {
  const a = splitLines(old);
  const b = splitLines(now);
  const all = ops(a, b);
  if (!all) return null;
  const rows: DiffRow[] = [];
  const changed = all.flatMap((op, i) => (op.kind === "eq" ? [] : [i]));
  let k = 0;
  while (k < changed.length) {
    // A hunk runs on while the next change is close enough to share context.
    const first = changed[k];
    let last = first;
    while (k + 1 < changed.length && changed[k + 1] - last <= 2 * context + 1) last = changed[++k];
    const start = Math.max(0, first - context);
    const end = Math.min(all.length, last + 1 + context);
    const span = all.slice(start, end);
    const olds = span.filter((op) => op.old !== null);
    const news = span.filter((op) => op.new !== null);
    const oldStart = olds[0]?.old ?? oldBefore(all, start);
    const newStart = news[0]?.new ?? newBefore(all, start);
    rows.push({ kind: "hunk", old: null, new: null, text: `@@ -${oldStart + 1},${olds.length} +${newStart + 1},${news.length} @@` });
    for (const op of span) {
      rows.push({
        kind: op.kind === "eq" ? "context" : op.kind,
        old: op.old === null ? null : op.old + 1,
        new: op.new === null ? null : op.new + 1,
        text: op.text,
      });
    }
    k++;
  }
  return { rows, bars: barsOf(rows), adds: rows.filter((r) => r.kind === "add").length, dels: rows.filter((r) => r.kind === "del").length };
}

// A hunk with nothing on one side starts where that side's previous line ended.
function oldBefore(all: Op[], at: number) {
  for (let i = at - 1; i >= 0; i--) if (all[i].old !== null) return all[i].old! + 1;
  return 0;
}
function newBefore(all: Op[], at: number) {
  for (let i = at - 1; i >= 0; i--) if (all[i].new !== null) return all[i].new! + 1;
  return 0;
}

function barsOf(rows: DiffRow[]): (Bar | null)[] {
  const bars: (Bar | null)[] = new Array(rows.length).fill(null);
  let i = 0;
  while (i < rows.length) {
    if (rows[i].kind !== "add" && rows[i].kind !== "del") {
      i++;
      continue;
    }
    const start = i;
    while (i < rows.length && (rows[i].kind === "add" || rows[i].kind === "del")) i++;
    const run = rows.slice(start, i);
    const adds = run.some((r) => r.kind === "add");
    const dels = run.some((r) => r.kind === "del");
    bars.fill(adds && dels ? "replaced" : adds ? "added" : "removed", start, i);
  }
  return bars;
}

/** Rows as a unified diff's text: `@@` headers and `+`/`-`/` ` lines. */
export function diffText(rows: readonly DiffRow[]): string {
  return rows
    .map((r) => (r.kind === "hunk" ? r.text : `${r.kind === "add" ? "+" : r.kind === "del" ? "-" : " "}${r.text}`))
    .join("\n");
}

/** The line numbers rows cover: the new side's, or the old side's when they only remove. */
export function diffSpan(rows: readonly DiffRow[]): { from: number; to: number } | null {
  const span = (nums: number[]) => (nums.length ? { from: Math.min(...nums), to: Math.max(...nums) } : null);
  return span(rows.flatMap((r) => (r.new === null ? [] : [r.new]))) ?? span(rows.flatMap((r) => (r.old === null ? [] : [r.old])));
}
