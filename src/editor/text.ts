/*
 * Reading code as text: how a file indents, the word under the pointer, and
 * the small formats the editor's notes and cards use. Pure, so tested alone.
 */

export const DEFAULT_TAB_WIDTH = 4;

/** Whether a file indents with tabs: most of its first indented lines do. */
export function hardTabs(text: string): boolean {
  let tabs = 0;
  let seen = 0;
  for (const line of text.split("\n")) {
    if (seen >= 50) break;
    if (line[0] !== "\t" && line[0] !== " ") continue;
    seen++;
    if (line[0] === "\t") tabs++;
  }
  return tabs * 2 > seen;
}

/**
 * The indent step of some lines, in columns: the commonest rise from one
 * non-blank line to the next, 2 to 8, 4 when there's none. Guides are drawn
 * at each step.
 */
export function indentStep(lines: readonly string[], tabWidth = DEFAULT_TAB_WIDTH): number {
  const rises = new Array<number>(9).fill(0);
  let last = 0;
  for (const line of lines) {
    const indent = columnsBefore(line, tabWidth);
    if (indent === null) continue;
    const rise = indent - last;
    if (rise >= 2 && rise <= 8) rises[rise]++;
    last = indent;
  }
  let best = 4;
  for (let step = 2; step <= 8; step++) {
    const better = rises[step] > rises[best] || (rises[step] === rises[best] && step === 4);
    if (better) best = step;
  }
  return rises[best] > 0 ? best : 4;
}

/** Columns of indentation before a line's text, tabs to the next stop; null when blank. */
export function columnsBefore(line: string, tabWidth = DEFAULT_TAB_WIDTH): number | null {
  let column = 0;
  for (const c of line) {
    if (c === " ") column++;
    else if (c === "\t") column += tabWidth - (column % tabWidth);
    else return c === "\r" || c === "\n" ? null : column;
  }
  return null;
}

/** A line with its tabs expanded to the next stop. */
export function expandTabs(line: string, tabWidth = DEFAULT_TAB_WIDTH): string {
  if (!line.includes("\t")) return line;
  let out = "";
  for (const c of line) {
    if (c === "\t") out += " ".repeat(tabWidth - (out.length % tabWidth));
    else out += c;
  }
  return out;
}

const WORD = /[\p{L}\p{N}_$]/u;
const isWord = (c: string | undefined) => c !== undefined && WORD.test(c);

/**
 * The word around index `at` of a line, when the character there is part of
 * one. Numbers don't count: marking every `0` says nothing.
 */
export function wordAt(line: string, at: number): { from: number; to: number } | null {
  if (at < 0 || at >= line.length || !isWord(line[at])) return null;
  let from = at;
  while (from > 0 && isWord(line[from - 1])) from--;
  let to = at;
  while (to < line.length && isWord(line[to])) to++;
  return /\d/.test(line[from]) ? null : { from, to };
}

/** Where `word` appears in a line as a whole word. */
export function occurrences(line: string, word: string): { from: number; to: number }[] {
  const found: { from: number; to: number }[] = [];
  if (!word) return found;
  for (let at = line.indexOf(word); at >= 0; at = line.indexOf(word, at + word.length)) {
    if (!isWord(line[at - 1]) && !isWord(line[at + word.length])) found.push({ from: at, to: at + word.length });
  }
  return found;
}

/** A piece of a hover card: code, highlighted in its language, or prose. */
export type HoverPart = { kind: "code"; lang: string; text: string } | { kind: "text"; text: string };

/** A hover's Markdown cut into the pieces its card stacks: each fenced block, the prose between, a rule as a break. */
export function hoverParts(markdown: string): HoverPart[] {
  const parts: HoverPart[] = [];
  let text: string[] = [];
  const flush = () => {
    const joined = text.join("\n").trim();
    if (joined) parts.push({ kind: "text", text: joined });
    text = [];
  };
  const lines = markdown.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith("```")) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && lines[i].trim() !== "```"; i++) code.push(lines[i]);
      if (code.join("\n").trim()) parts.push({ kind: "code", lang: trimmed.slice(3).trim(), text: code.join("\n") });
    } else if (trimmed === "---" || trimmed === "***" || trimmed === "___") {
      flush();
    } else {
      text.push(lines[i]);
    }
  }
  flush();
  return parts;
}

/** A span of seconds as a short "how long ago". */
export function ago(seconds: number): string {
  const [minute, hour, day] = [60, 3600, 86400];
  const s = Math.max(0, Math.floor(seconds));
  if (s < hour) return `${Math.max(1, Math.floor(s / minute))} min ago`;
  if (s < day) return `${Math.floor(s / hour)} hr ago`;
  if (s < 2 * day) return "yesterday";
  if (s < 30 * day) return `${Math.floor(s / day)} days ago`;
  if (s < 365 * day) return `${Math.floor(s / (30 * day))} mo ago`;
  return `${Math.floor(s / (365 * day))} yr ago`;
}

/** A commit's date, as "Nov 3, 2026". */
export const commitDate = (time: number) =>
  new Date(time * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export const shortSha = (sha: string) => sha.slice(0, 7);
