// Markdown text to top-level blocks, as md.rs parsed it: front matter and
// footnotes hidden, pasted markup fenced as code, local link targets with
// spaces bracketed, and a trailing unclosed fence noticed.
import { Marked, type Token, type Tokens, type TokenizerExtension } from "marked";

/** Front matter at the very top: `---` YAML or `+++` TOML. */
const FRONT_MATTER = /^(?:---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)|\+\+\+[ \t]*\n[\s\S]*?\n\+\+\+[ \t]*(?:\n|$))/;

/** A footnote's definition, `[^1]: …` with its indented lines: hidden, as md.rs did. */
const footnoteDefinition: TokenizerExtension = {
  name: "footnoteDefinition",
  level: "block",
  start: (src) => src.match(/^\[\^[^\]\s]+\]:/m)?.index,
  tokenizer(src) {
    const match = /^\[\^[^\]\s]+\]:[^\n]*(?:\n(?:[ \t]+[^\n]*|[ \t]*(?=\n[ \t]+\S)))*(?:\n|$)/.exec(src);
    return match ? { type: "footnoteDefinition", raw: match[0] } : undefined;
  },
};

/** A footnote's reference, `[^1]`: hidden too. */
const footnoteReference: TokenizerExtension = {
  name: "footnoteReference",
  level: "inline",
  start: (src) => src.indexOf("[^"),
  tokenizer(src) {
    const match = /^\[\^[^\]\s]+\]/.exec(src);
    return match ? { type: "footnoteReference", raw: match[0] } : undefined;
  },
};

const options = { gfm: true };
const soft = new Marked({ ...options, breaks: false });
soft.use({ extensions: [footnoteDefinition, footnoteReference] });
const hard = new Marked({ ...options, breaks: true });
hard.use({ extensions: [footnoteDefinition, footnoteReference] });

/** One top-level block: its token, where its source is, and its index. */
export interface Block {
  token: Token;
  /** Offsets into the normalized source (see [`normalize`]). */
  start: number;
  end: number;
  index: number;
  /** A code fence still open at the end of the text: it's streaming in. */
  open?: boolean;
}

export interface Parsed {
  /** The text as parsed. */
  source: string;
  blocks: Block[];
}

/** The text as it's parsed: line endings made `\n`, front matter gone, markup fenced, spaced paths bracketed. */
export function normalize(text: string): string {
  let s = text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
  const front = FRONT_MATTER.exec(s);
  if (front) s = s.slice(front[0].length);
  return bracketSpacedPaths(fenceMarkup(s));
}

/** Lex `text` into top-level blocks. `breaks` makes single newlines line breaks, as messages read. */
export function parse(text: string, breaks: boolean): Parsed {
  const source = normalize(text);
  const tokens = (breaks ? hard : soft).lexer(source);
  const blocks: Block[] = [];
  let at = 0;
  tokens.forEach((token) => {
    const start = at;
    at += token.raw.length;
    if (token.type === "space" || token.type === "def" || token.type === "footnoteDefinition") return;
    blocks.push({ token, start, end: at, index: blocks.length });
  });
  const last = blocks[blocks.length - 1];
  if (last?.token.type === "code" && endsInOpenFence(source) && (last.token as Tokens.Code).codeBlockStyle !== "indented") last.open = true;
  return { source, blocks };
}

/** Whether `text` ends inside a fenced code block that hasn't been closed. */
export function endsInOpenFence(text: string): boolean {
  let open: { c: string; n: number } | null = null;
  for (const line of text.split("\n")) {
    const t = line.trimStart();
    const c = t[0];
    if (c !== "`" && c !== "~") continue;
    let run = 0;
    while (t[run] === c) run++;
    if (run < 3) continue;
    if (!open) open = { c, n: run };
    else if (open.c === c && run >= open.n && !t.slice(run).trim()) open = null;
  }
  return open !== null;
}

/**
 * HTML agents write for layout (`<details>`, `<kbd>`, `<br>`…), whose text
 * reads fine once its tags are gone. Other markup is fenced by [`fenceMarkup`].
 */
const PROSE_TAGS = new Set(
  "a abbr audio b blockquote br center code dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p picture pre s small source span strong sub summary sup table tbody td th thead tr u ul video".split(
    " ",
  ),
);

/**
 * `text` with raw markup that starts a line (an SVG, an XML document, a
 * plist) fenced as code, through its root element's end: Markdown would drop
 * the tags, which for such markup is nearly all of it.
 */
export function fenceMarkup(text: string): string {
  if (!text.includes("<")) return text;
  const lower = text.toLowerCase();
  let out = "";
  let fence: string | null = null;
  let changed = false;
  let pos = 0;
  while (pos < text.length) {
    const nl = text.indexOf("\n", pos);
    const lineEnd = nl < 0 ? text.length : nl + 1;
    const line = text.slice(pos, lineEnd);
    const trimmed = line.trimStart();
    if (fence) {
      if (trimmed.startsWith(fence)) fence = null;
    } else if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      fence = trimmed.slice(0, 3);
    } else if (trimmed.trim()) {
      // From the line's first mark; a blank line's "rest" would be the next line.
      const end = markupEnd(text, lower, pos + (line.length - trimmed.length));
      if (end !== null) {
        out += "\n```html\n" + text.slice(pos, end) + "\n```\n";
        const after = text.indexOf("\n", end);
        const next = after < 0 ? text.length : after + 1;
        const rest = text.slice(end, next).trim();
        if (rest) out += rest + "\n";
        changed = true;
        pos = next;
        continue;
      }
    }
    out += line;
    pos = lineEnd;
  }
  return changed ? out : text;
}

const isAlpha = (c: string | undefined) => !!c && /[a-zA-Z]/.test(c);

/** Where markup starting at `at` ends: after its root's closing tag, or its opening tag if that closes itself. */
function markupEnd(text: string, lower: string, at: number): number | null {
  if (text[at] !== "<" || !(isAlpha(text[at + 1]) || text[at + 1] === "?" || text[at + 1] === "!")) return null;
  let open = at;
  while (text[open + 1] !== undefined && !isAlpha(text[open + 1])) {
    const next = text.indexOf("<", open + 1);
    if (next < 0) return null;
    open = next;
  }
  let nameEnd = open + 1;
  while (nameEnd < text.length && /[a-zA-Z0-9\-_:.]/.test(text[nameEnd])) nameEnd++;
  const name = lower.slice(open + 1, nameEnd);
  if (PROSE_TAGS.has(name)) return null;
  const gt = text.indexOf(">", nameEnd);
  if (gt < 0) return null;
  const tagEnd = gt + 1;
  if (text[tagEnd - 2] === "/") return tagEnd;
  const close = `</${name}>`;
  const found = lower.indexOf(close, tagEnd);
  return found < 0 ? null : found + close.length;
}

/**
 * Link and image targets that are local paths with spaces in them, bracketed
 * (`](</a b.png>)`) so Markdown reads them whole, as core's
 * `bracket_spaced_paths` did. Code fences are left alone.
 */
export function bracketSpacedPaths(text: string): string {
  if (!text.includes("](")) return text;
  let out = "";
  let fence: string | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const trimmed = line.trimStart();
    const marker = ["```", "~~~"].find((m) => trimmed.startsWith(m)) ?? null;
    if (!fence && marker) fence = marker;
    else if (fence && marker === fence && !trimmed.replace(new RegExp(`^\\${fence[0]}+`), "").trim()) fence = null;
    if (fence || marker) {
      out += line;
      continue;
    }
    let rest = line;
    for (let at = rest.indexOf("]("); at >= 0; at = rest.indexOf("](")) {
      out += rest.slice(0, at + 2);
      rest = rest.slice(at + 2);
      const end = rest.indexOf(")");
      if (end < 0) break;
      const target = rest.slice(0, end);
      const local = target.startsWith("/") || target.startsWith("~/") || target.startsWith("file://");
      if (local && target.includes(" ") && !/["<(]/.test(target) && !target.endsWith(" ")) {
        out += `<${target}>`;
        rest = rest.slice(end);
      }
    }
    out += rest;
  }
  return out;
}

/** The size an `<img>` asks for. */
export interface Sizing {
  /** Pixels, or a percentage of the page as `"50%"`. */
  width?: number | string;
  height?: number;
}

/** Each `<img>` in some HTML: its `src`, `alt`, and the size it asks for. */
export function htmlImages(html: string): Array<{ src: string; alt: string; sizing: Sizing }> {
  const out: Array<{ src: string; alt: string; sizing: Sizing }> = [];
  const lower = html.toLowerCase();
  let at = 0;
  for (let start = lower.indexOf("<img", at); start >= 0; start = lower.indexOf("<img", at)) {
    const gt = lower.indexOf(">", start);
    const end = gt < 0 ? html.length : gt;
    const tag = html.slice(start, end);
    const attr = (name: string): string | undefined => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s/>]+))`, "i").exec(tag);
      return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
    };
    const src = attr("src");
    if (src) {
      const sizing: Sizing = {};
      const width = extent(attr("width"));
      if (width !== undefined) sizing.width = width;
      const height = extent(attr("height"));
      if (typeof height === "number") sizing.height = height;
      out.push({ src, alt: attr("alt") ?? "", sizing });
    }
    at = end;
  }
  return out;
}

function extent(value: string | undefined): number | string | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (v.endsWith("%")) {
    const p = Number(v.slice(0, -1).trim());
    return p > 0 ? `${Math.min(p, 100)}%` : undefined;
  }
  const n = Number(v.replace(/px$/, "").trim());
  return n > 0 ? n : undefined;
}

/** Which way an HTML block asks to line up: `align="center"`, a centring style, or `<center>`. */
export function htmlAlign(html: string): "left" | "center" | "right" {
  const squeezed = html.toLowerCase().replace(/[\s"']/g, "");
  const asks = (side: string) => squeezed.includes(`align=${side}`) || squeezed.includes(`text-align:${side}`);
  if (asks("center") || squeezed.startsWith("<center")) return "center";
  if (asks("right")) return "right";
  return "left";
}

/** Text inside HTML blocks (e.g. `<details>`), without the tags. */
export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>?/g, ""))
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", "#39": "'" };

/** The few HTML entities text comes with, decoded. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/** A token's text as it reads, for column widths. */
function plain(tokens: Token[] | undefined): string {
  return (tokens ?? []).map((t) => ("tokens" in t && t.tokens ? plain(t.tokens) : "text" in t ? String(t.text) : "")).join("");
}

/**
 * How wide each column of a table should be, as fractions of the whole: by
 * its longest cell, within limits so short columns stay readable and long
 * ones wrap instead of crowding the rest out.
 */
export function columnWidths(table: Tokens.Table): number[] {
  const longest: number[] = [];
  for (const row of [table.header, ...table.rows]) {
    row.forEach((cell, c) => {
      longest[c] = Math.max(longest[c] ?? 0, [...plain(cell.tokens)].length);
    });
  }
  const weights = longest.map((n) => Math.min(40, Math.max(6, n)));
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => w / total);
}
