// What the composer holds, as the GPUI composer's doc.rs and mentions.rs had
// it: text in which each chip is one object character (U+FFFC), the chips in
// the order they appear, and the chips the app makes (files, lines, diffs,
// quotes, comments).
import { fileKind, GLYPHS, type IconName } from "../ui";
import { OBJ, type Chip, type Draft } from "../ipc/types";

export { OBJ };
export type { Chip, Draft };

export const emptyDraft = (): Draft => ({ text: "", chips: [] });

/** Text from outside, with any stray object characters taken out, so pasted text can't forge chips. */
export function strip(text: string): string {
  return text.replaceAll(OBJ, "").replace(/\r\n?/g, "\n");
}

export const plain = (text: string): Draft => ({ text: strip(text), chips: [] });
export const chipDraft = (chip: Chip, after = ""): Draft => ({ text: OBJ + strip(after), chips: [chip] });

/** Chips before UTF-16 offset `at`. */
export const chipsBefore = (text: string, at: number) => text.slice(0, at).split(OBJ).length - 1;

/** What's in `from..to`, chips and all. */
export function slice(draft: Draft, from: number, to: number): Draft {
  const first = chipsBefore(draft.text, from);
  const text = draft.text.slice(from, to);
  const count = text.split(OBJ).length - 1;
  return { text, chips: draft.chips.slice(first, first + count) };
}

/** Leading and trailing whitespace off; chips are never whitespace. */
export function trimmed(draft: Draft): Draft {
  const start = draft.text.length - draft.text.trimStart().length;
  const end = Math.max(start, draft.text.trimEnd().length);
  return slice(draft, start, end);
}

export function concat(...parts: Draft[]): Draft {
  return { text: parts.map((p) => p.text).join(""), chips: parts.flatMap((p) => p.chips) };
}

/** The text with each chip written as `f` says (compose.rs's `render_with`). */
export function render(draft: Draft, f: (chip: Chip) => string): string {
  let out = "";
  let i = 0;
  const pieces = draft.text.split(OBJ);
  pieces.forEach((piece, n) => {
    out += piece;
    if (n < pieces.length - 1) {
      const chip = draft.chips[i++];
      if (chip) out += f(chip);
    }
  });
  return out;
}

/** Backslash-escape what Markdown would otherwise read as syntax. */
const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>]/g, (c) => `\\${c}`);

/** A chip's icon as its transcript link carries it, with the picture's path after a `#`. */
export function chipIcon(icon: string, image: string | null): string {
  if (!image) return icon;
  return `${icon}#${image.replace(/[%|#<>\\&\n]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`)}`;
}

/** What a chip becomes when the text leaves the composer: by name (a title), by path (the agent), or as a chip link (the transcript). */
export type Mentions = "names" | "paths" | "chips";

/** The backend renders drafts itself on send; this is the same, for titles and tests. */
export function renderAs(draft: Draft, mode: Mentions): string {
  return render(draft, (chip) =>
    mode === "names" ? chip.label : mode === "paths" ? chip.sent : `[${escapeMarkdown(chip.label)}](<chip:${chipIcon(chip.icon, chip.image)}|${chip.reference.replace(/[<>\n]/g, "")}>)`,
  );
}

// ── Words ─────────────────────────────────────────────────────────────────

type Class = "space" | "word" | "punct";
const classOf = (c: string): Class => (/\s/.test(c) ? "space" : /[\p{L}\p{N}_]/u.test(c) ? "word" : "punct");

/** Where the word before `at` starts: past any spaces, then a run of one kind of character. A chip is a word to itself. */
export function prevWord(text: string, at: number): number {
  let i = at;
  while (i > 0 && classOf(text[i - 1]) === "space") i--;
  if (i === 0) return 0;
  if (text[i - 1] === OBJ) return i - 1;
  const kind = classOf(text[i - 1]);
  while (i > 0 && text[i - 1] !== OBJ && classOf(text[i - 1]) === kind) i--;
  return i;
}

/** Where the word after `at` ends. */
export function nextWord(text: string, at: number): number {
  let i = at;
  while (i < text.length && classOf(text[i]) === "space") i++;
  if (i >= text.length) return text.length;
  if (text[i] === OBJ) return i + 1;
  const kind = classOf(text[i]);
  while (i < text.length && text[i] !== OBJ && classOf(text[i]) === kind) i++;
  return i;
}

// ── Menus ─────────────────────────────────────────────────────────────────

/** The `@query` being typed before the caret: where its `@` is, and the query. */
export function queryAt(text: string, cursor: number): { at: number; query: string } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) return null;
  const query = before.slice(at + 1);
  if (/\s/.test(query)) return null;
  // An `@` inside a word, as in an email address, isn't a mention.
  const prev = before[at - 1];
  return prev === undefined || /\s/.test(prev) || prev === "(" || prev === OBJ ? { at, query } : null;
}

/** The slash command being typed at the very start, up to the caret. */
export function commandPrefix(text: string, cursor: number): string | null {
  const before = text.slice(0, cursor);
  if (!before.startsWith("/")) return null;
  const prefix = before.slice(1);
  return /\s/.test(prefix) ? null : prefix;
}

/** A known command leading the draft, `/` included, to tint: its end. */
export function commandEnd(text: string, commands: readonly string[]): number | null {
  if (!text.startsWith("/")) return null;
  const rest = text.slice(1);
  const m = /\s/.exec(rest);
  const name = rest.slice(0, m ? m.index : rest.length);
  return name && commands.includes(name) ? name.length + 1 : null;
}

/** The app's own command, expanded by the backend before it's sent. */
export const APP_COMMANDS: [string, string][] = [["prototype", "Design screens on a canvas you can click through"]];

/** The app's commands (unless the agent has its own of that name) and the agent's, starting with `prefix`. */
export function commandMatches(prefix: string, agent: [string, string][]): [string, string][] {
  const p = prefix.toLowerCase();
  return APP_COMMANDS.filter(([name]) => !agent.some(([n]) => n === name))
    .concat(agent)
    .filter(([name]) => name.toLowerCase().startsWith(p));
}

/** `/name` in place of the command typed, with the separator after it, so the caret lands where arguments begin. */
export function fillCommand(text: string, name: string): { to: number; insert: string } {
  const m = /\s/.exec(text);
  const end = m ? m.index : text.length;
  const separator = text[end];
  return separator === undefined ? { to: end, insert: `/${name} ` } : { to: end + 1, insert: `/${name}${separator}` };
}

// ── The clipboard ─────────────────────────────────────────────────────────

/** A composer's copy on the clipboard, beside its text, so pasting it back brings the chips. */
export const CLIP_MIME = "application/x-chat-composer";

export function toClip(part: Draft): { plain: string; json: string } {
  return { plain: render(part, (c) => c.sent), json: JSON.stringify({ text: part.text, chips: part.chips }) };
}

/** A clip read back, or null if it isn't a whole one. */
export function fromClip(json: string | null | undefined): Draft | null {
  if (!json) return null;
  try {
    const clip = JSON.parse(json);
    if (typeof clip?.text !== "string" || !Array.isArray(clip.chips)) return null;
    const text = clip.text.replace(/\r\n?/g, "\n");
    if (text.split(OBJ).length - 1 !== clip.chips.length) return null;
    const chips: Chip[] = clip.chips.map((c: Partial<Chip>) => ({
      label: String(c.label ?? ""),
      sent: String(c.sent ?? ""),
      reference: String(c.reference ?? ""),
      icon: String(c.icon ?? ""),
      image: c.image ?? null,
    }));
    return { text, chips };
  } catch {
    return null;
  }
}

// ── Icons ─────────────────────────────────────────────────────────────────

// Glyphs whose file, as icons.rs names it, isn't the glyph's name.
const FILES: Partial<Record<string, string>> = {
  compose: "square-pen",
  branch: "git-branch",
  worktree: "git-fork",
  commit: "git-commit",
  submodule: "folder-git",
  columns: "columns-2",
  rows: "rows-2",
  "open-ai": "openai",
  graph: "git-graph",
  filter: "list-filter",
  "type-param": "type",
};
const BY_FILE = new Map(Object.entries(FILES).map(([glyph, file]) => [file!, glyph]));
const KNOWN = new Set<string>(GLYPHS);

/** An icon as a chip carries it, as the GPUI app wrote it: `app-icons/file-code.svg`, `icons/folder.svg`. */
export function iconPath(name: IconName): string {
  return KNOWN.has(name) ? `app-icons/${FILES[name] ?? name}.svg` : `icons/${name}.svg`;
}

/** A chip's icon to draw. */
export function chipGlyph(icon: string): IconName {
  const file = icon.slice(icon.lastIndexOf("/") + 1).replace(/\.svg$/i, "");
  const name = BY_FILE.get(file) ?? file;
  if (KNOWN.has(name) || ["file", "folder", "folder-open", "search", "eye", "bot"].includes(name)) return name as IconName;
  return name.startsWith("folder") ? "folder" : "file";
}

// ── Chips ─────────────────────────────────────────────────────────────────

const baseName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
const extension = (path: string) => {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : "";
};
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i;

/** How a path is sent to the agent: relative to the project where it can be. */
export function sentPath(path: string, root: string | null | undefined): string {
  if (root) {
    const r = root.replace(/[\\/]+$/, "");
    if (path.startsWith(r + "/") || path.startsWith(r + "\\")) return `@${path.slice(r.length + 1)}`;
  }
  return `@${path}`;
}

/** The icon for a path, by what kind of file it is. */
export const pathIcon = (path: string, dir: boolean) => iconPath(dir ? "folder" : fileKind(path).icon);

/** A chip of `label`, sending `sent` in its place. */
export const mention = (label: string, sent: string, icon: string, image: string | null = null): Chip => ({ label, sent, reference: sent, icon, image });

export function pathChip(path: string, root: string | null | undefined, dir = false): Chip {
  return mention(baseName(path), sentPath(path, root), pathIcon(path, dir), !dir && IMAGE.test(path) ? path : null);
}

/** A chip standing for a snippet: drawn as `label`, kept in the transcript as `reference`, sending `body`. */
export const snippet = (label: string, reference: string, body: string, icon: string): Chip => ({ label, sent: body, reference, icon, image: null });

/** `text` fenced as a code block, with a fence longer than any backtick run inside. */
export function codeBlock(lang: string, text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(longest + 1, 3));
  return `${fence}${lang}\n${text.replace(/\n+$/, "")}\n${fence}`;
}

/** `name:12-30`, or `name:12` for one line. */
export const linesLabel = (name: string, first: number, last: number) => (first === last ? `${name}:${first}` : `${name}:${first}-${last}`);

/** Text selected in the transcript, quoted. The chip shows how it starts. */
export function quoteChip(text: string): Chip {
  const SHOWN = 28;
  const first = text.split("\n").map((l) => l.trim()).find((l) => l) ?? "";
  const chars = [...first];
  let label = chars.slice(0, SHOWN).join("");
  if (chars.length > SHOWN || text.trim().split("\n").length > 1) label = `${label.trimEnd()}…`;
  const quoted = text
    .replace(/^\n+|\n+$/g, "")
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  return snippet(`“${label}”`, "quote", `\n\n${quoted}\n\n`, iconPath("message"));
}

/** Lines of a file, by their 1-based numbers. */
export function fileLinesChip(path: string, root: string | null | undefined, first: number, last: number, text: string): Chip {
  const at = sentPath(path, root);
  const reference = linesLabel(at, first, last);
  const body = `\n\n${reference}\n${codeBlock(extension(path), text)}\n\n`;
  return snippet(linesLabel(baseName(path), first, last), reference, body, pathIcon(path, false));
}

/** Rows of a diff, already marked `+`, `-` or ` `; `lines` are the numbers they cover. */
export function diffLinesChip(path: string, root: string | null | undefined, lines: [number, number] | null, diff: string): Chip {
  const name = baseName(path);
  const at = sentPath(path, root);
  const [label, reference] = lines ? [linesLabel(name, ...lines), linesLabel(at, ...lines)] : [name, at];
  return snippet(label, reference, `\n\n${reference} (diff)\n${codeBlock("diff", diff)}\n\n`, iconPath("file-diff"));
}

/** The longest quote a comment keeps, for its hover card. */
export const ABOUT = 400;

/** A comment as a chip's reference, escaped so a Markdown link target keeps it whole (mention.rs). */
export function commentReference(comment: { about: string; text: string; span?: unknown }): string {
  const json = JSON.stringify(comment.span === undefined || comment.span === null ? { about: comment.about, text: comment.text } : { about: comment.about, text: comment.text, span: comment.span });
  const safe = " -_.,:;!?'\"(){}=+*/#@$^~|";
  let out = "comment:";
  for (const b of new TextEncoder().encode(json)) {
    const c = String.fromCharCode(b);
    out += b < 128 && (/[A-Za-z0-9]/.test(c) || safe.includes(c)) ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** `base` (a quote's or lines' chip) with `text` said about it: drawn the same, sending what it quotes then the comment. */
export function commentChip(base: Chip, about: string, text: string, span?: unknown): Chip {
  let a = about.trim();
  if ([...a].length > ABOUT) a = [...a].slice(0, ABOUT).join("").trimEnd() + "…";
  const said = text.trim();
  return { ...base, sent: `${base.sent.trimEnd()}\n\n${said}\n\n`, reference: commentReference({ about: a, text: said, span }) };
}
