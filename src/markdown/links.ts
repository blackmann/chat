// What a link in a message points at, and the file paths written in its
// prose: md.rs's `path_spans`/`is_path`, transcript.rs's `link_path` parsing,
// and mention.rs's chip references, without touching the disk.

/** How agents link to a thread: `[its title](chat://thread/<id>)`. */
export const THREAD_LINK = "chat://thread/";
/** How agents link to a canvas: `[its name](chat://canvas/<folder>)`. */
export const CANVAS_LINK = "chat://canvas/";

/** Lines a link names, 1-based and inclusive. */
export interface Lines {
  start: number;
  end: number;
}

/** A link's target, by kind. */
export type LinkTarget =
  | { kind: "web"; url: string }
  | { kind: "thread"; id: number }
  | { kind: "canvas"; folder: string }
  /** A file or folder, as written (relative ones still relative), with the lines and column it names. */
  | { kind: "file"; path: string; lines?: Lines; column?: number }
  /** Another app's scheme, such as `vscode://` or `zed://`. */
  | { kind: "scheme"; url: string }
  | { kind: "chip"; chip: Chip }
  | { kind: "other"; url: string };

/** Whether `url` belongs in the browser (or mail client) rather than the app. */
export function isWeb(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:");
}

/** The thread a `chat://thread/<id>` link points to. */
export function threadLink(url: string): number | null {
  if (!url.startsWith(THREAD_LINK)) return null;
  const rest = url.slice(THREAD_LINK.length).replace(/\/+$/, "");
  return /^-?\d+$/.test(rest) ? Number(rest) : null;
}

/** The folder of the canvas a `chat://canvas/<folder>` link points to. */
export function canvasLink(url: string): string | null {
  if (!url.startsWith(CANVAS_LINK)) return null;
  const folder = url.slice(CANVAS_LINK.length).replace(/\/+$/, "");
  return folder || null;
}

/** `%XX` escapes decoded byte-wise as UTF-8; input that isn't valid comes back as it was. */
export function percentDecode(s: string): string {
  if (!s.includes("%")) return s;
  const bytes: number[] = [];
  const raw = new TextEncoder().encode(s);
  for (let i = 0; i < raw.length; i++) {
    const hex = raw[i] === 0x25 && i + 2 < raw.length ? String.fromCharCode(raw[i + 1], raw[i + 2]) : "";
    if (/^[0-9a-fA-F]{2}$/.test(hex)) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(raw[i]);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return s;
  }
}

/** `12` or `12-20` as a range of lines. */
export function lineRange(s: string): Lines | null {
  const [a, b = a] = s.split("-", 2);
  if (!/^\d+$/.test(a)) return null;
  const start = Number(a);
  if (start < 1) return null;
  const end = /^\d+$/.test(b) ? Number(b) : start;
  return { start, end: Math.max(start, end) };
}

/** GitHub's `L12` or `L12-L20` anchors. */
export function anchorLines(anchor: string): Lines | null {
  if (!anchor.startsWith("L")) return null;
  return lineRange(anchor.slice(1).replace("-L", "-"));
}

/**
 * A link as a file and the lines it names: `file://` URLs and paths, absolute,
 * `~/` or relative, ending in `:12`, `:12:3`, `:12-20`, `#L12` or `#L12-L20`.
 * `exists` (when given) says whether a candidate is a real file, so a name
 * that itself ends in `:12` stays whole, as transcript.rs's `link_path` did.
 */
export function filePath(url: string, exists?: (path: string) => boolean): { path: string; lines?: Lines; column?: number } | null {
  let raw = url.startsWith("file://") ? url.slice("file://".length) : url;
  let anchor: string | undefined;
  const hash = raw.indexOf("#");
  if (hash >= 0) {
    anchor = raw.slice(hash + 1);
    raw = raw.slice(0, hash);
  }
  raw = raw.split("?")[0];
  raw = percentDecode(raw);
  // `file:///C:/x` on Windows.
  if (/^\/[a-zA-Z]:\//.test(raw)) raw = raw.slice(1);
  if (!raw || raw.includes("://")) return null;
  let lines = anchor ? (anchorLines(anchor) ?? undefined) : undefined;
  let column: number | undefined;
  let candidate = raw;
  const suffix: string[] = [];
  for (let i = 0; i < 2; i++) {
    if (exists?.(candidate)) break;
    const at = candidate.lastIndexOf(":");
    if (at < 0) break;
    const tail = candidate.slice(at + 1);
    if (!tail || !/^[\d-]+$/.test(tail)) break;
    suffix.unshift(tail);
    candidate = candidate.slice(0, at);
  }
  if (!candidate) return null;
  if (!lines && suffix.length) lines = lineRange(suffix[0]) ?? undefined;
  if (suffix.length > 1 && /^\d+$/.test(suffix[1])) column = Number(suffix[1]);
  return { path: candidate, ...(lines && { lines }), ...(column !== undefined && { column }) };
}

/** What a link's `href` points at. */
export function parseLink(href: string, exists?: (path: string) => boolean): LinkTarget {
  if (href.startsWith("chip:")) return { kind: "chip", chip: parseChip(href)! };
  if (isWeb(href)) return { kind: "web", url: href };
  const thread = threadLink(href);
  if (thread !== null) return { kind: "thread", id: thread };
  const canvas = canvasLink(href);
  if (canvas !== null) return { kind: "canvas", folder: canvas };
  if (href.startsWith("file://") || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) || /^[a-zA-Z]:[\\/]/.test(href)) {
    const file = filePath(href, exists);
    if (file) return { kind: "file", ...file };
  }
  if (href.includes("://")) return { kind: "scheme", url: href };
  return { kind: "other", url: href };
}

/**
 * Where `s` names files or folders in plain text: `src/x.rs`, `src/x.rs:12`,
 * `./out/a.webm`, `/Users/me/notes`, `~/Downloads/a.png`. Relative paths need
 * a folder and an extension, so prose like "and/or" stays text. Ranges are
 * UTF-16 offsets into `s`.
 */
export function pathSpans(s: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const re = /\S+/g;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const word = m[0];
    const lead = word.length - word.replace(/^[([<"'`]+/, "").length;
    const trimmed = word.slice(lead).replace(/[)\]>"'`.,;:!?]+$/, "");
    if (isPath(trimmed)) spans.push([m.index + lead, m.index + lead + trimmed.length]);
  }
  return spans;
}

const ALNUM = /^[\p{L}\p{N}]$/u;

/** Whether a word reads as a path (see [`pathSpans`]). */
export function isPath(word: string): boolean {
  if (word.includes("://") || !word.includes("/")) return false;
  // A trailing `:12`, `:12:3` or `:12-20`.
  let path = word;
  for (let i = 0; i < 2; i++) {
    const at = path.lastIndexOf(":");
    if (at < 0) break;
    const tail = path.slice(at + 1);
    if (tail && /^[\d-]+$/.test(tail)) path = path.slice(0, at);
    else break;
  }
  for (const c of path) if (!ALNUM.test(c) && !"/._-~@+".includes(c)) return false;
  if (path.includes("//")) return false;
  const parts = path.split("/").filter(Boolean).length;
  if (path.startsWith("/") || path.startsWith("~/")) return parts >= 2;
  const first = path[0] ?? " ";
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot >= 0 ? name.slice(0, dot) : "";
  const ext = dot >= 0 ? name.slice(dot + 1) : "";
  const named = dot >= 0 && stem.length > 0 && ext.length >= 1 && ext.length <= 10 && /^[A-Za-z0-9]+$/.test(ext) && /[A-Za-z]/.test(ext);
  return parts >= 2 && (ALNUM.test(first) || first === "." || first === "_") && (named || path.startsWith("./") || path.startsWith("../"));
}

/**
 * A code span that is one absolute path with spaces in it, like
 * `/Users/me/Library/Application Support/x.jpg`. Only a candidate: it's a
 * link once the app says it exists, so `/usr/bin/env node` stays text.
 */
export function spacedPath(code: string): string | null {
  const path = code.trim();
  const spaced = path.includes(" ") && !/[\n\t]/.test(path) && !path.includes("  ");
  if (!spaced || !(path.startsWith("/") || path.startsWith("~/")) || !isPath(path.replaceAll(" ", "_"))) return null;
  return path;
}

/** A comment on part of the transcript or on lines of code, as it rides in a chip's reference. */
export interface Comment {
  /** The quoted text, or the lines' reference (`Sprite.swift:44–47`). */
  about: string;
  text: string;
  /** The quoted span's ends in the thread's transcript, as the app stores them. */
  span?: unknown;
}

/** A composer chip sent in a message: `[label](<chip:icon|reference>)`. */
export interface Chip {
  /** The icon as written, such as `app-icons/file-code.svg`. */
  icon: string;
  /** Its glyph name for `<Icon>`, such as `file-code`. */
  glyph: string;
  /** A picture to show while hovered: an image file, or an annotation's screenshot. */
  image?: string;
  /** What the agent was sent, such as `@src/a.rs`, or a comment's reference. */
  reference: string;
  /** The comment it carries, if it's a comment's chip. */
  comment?: Comment;
  /** What was said in a page annotation (`Annotation 2 on button.cta — Make this bigger`). */
  note?: string;
}

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i;

/** Whether a path names a picture the app shows. */
export function isImage(path: string): boolean {
  return IMAGE.test(path);
}

/** A chip's icon segment: `icon` or `icon#/escaped/picture.png`, as mention.rs's `chip_icon` wrote it. */
export function readChipIcon(segment: string): { icon: string; image?: string } {
  const at = segment.indexOf("#");
  if (at < 0) return { icon: segment };
  const image = percentDecode(segment.slice(at + 1));
  return { icon: segment.slice(0, at), ...(image && { image }) };
}

const COMMENT = "comment:";

/** The comment a chip's reference holds, if it's a comment's. */
export function commentFromReference(reference: string): Comment | null {
  if (!reference.startsWith(COMMENT)) return null;
  try {
    const value = JSON.parse(percentDecode(reference.slice(COMMENT.length)));
    if (typeof value?.about === "string" && typeof value?.text === "string") return value as Comment;
  } catch {
    // Not a comment after all.
  }
  return null;
}

/** What was said in a page annotation, from its chip's reference. */
export function annotationNote(reference: string): string | null {
  if (!reference.startsWith("Annotation ")) return null;
  const at = reference.indexOf(" — ");
  if (at < 0) return null;
  return reference.slice(at + 3).trim() || null;
}

/** An icon as written in a chip (`app-icons/file-code.svg`) by its glyph name (`file-code`). */
export function glyphName(icon: string): string {
  const base = icon.slice(icon.lastIndexOf("/") + 1).replace(/\.svg$/i, "");
  return ICON_FILES[base] ?? base;
}

// Icons whose file, as the GPUI app's chips name it, isn't the glyph's name (composer/doc.ts's FILES, turned round).
const ICON_FILES: Record<string, string> = {
  "square-pen": "compose",
  "git-branch": "branch",
  "git-fork": "worktree",
  "git-commit": "commit",
  "folder-git": "submodule",
  "columns-2": "columns",
  "rows-2": "rows",
  openai: "open-ai",
  "git-graph": "graph",
  "list-filter": "filter",
  type: "type-param",
};

/** A `chip:icon|reference` link target read back, or null when it isn't one. */
export function parseChip(href: string): Chip | null {
  if (!href.startsWith("chip:")) return null;
  const target = href.slice("chip:".length);
  const bar = target.indexOf("|");
  const segment = bar < 0 ? target : target.slice(0, bar);
  const reference = bar < 0 ? "" : target.slice(bar + 1);
  let { icon, image } = readChipIcon(segment);
  // Sent before chips kept their picture: an image's own path.
  if (!image && reference.startsWith("@")) {
    const path = reference.slice(1);
    if ((path.startsWith("/") || path.startsWith("~/") || path.startsWith("file://")) && isImage(path)) image = path.replace(/^file:\/\//, "");
  }
  const comment = commentFromReference(reference) ?? undefined;
  const note = comment ? undefined : (annotationNote(reference) ?? undefined);
  return { icon, glyph: glyphName(icon), reference, ...(image && { image }), ...(comment && { comment }), ...(note && { note }) };
}
