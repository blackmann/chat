// How a page annotation goes into the message: a chip labelled with its
// number and element, sending what the agent needs to find and change it
// (browser.rs's annotation_mention). On a canvas, the screen is named and
// its file sent as a path in the project, so the agent edits the right one.
import type { Chip } from "../ipc";
import { codeBlock, iconPath, sentPath } from "../composer/doc";

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Annotation {
  id: number;
  comment: string;
  selector: string;
  html: string;
  text: string;
  styles: Record<string, string>;
  source: string | null;
  rect: Rect;
  viewport: { width: number; height: number };
  url: string;
  title: string;
  screen: { canvas: string; artboard: string; name: string; file: string } | null;
  send: boolean;
  scope: string | null;
}

/** An annotation the app took, with its picture: the `n`th in the message. */
export interface Note {
  annotation: Annotation;
  image: string | null;
  n: number;
}

/** The end of a selector, for a chip: `button.cta` rather than the path to it. */
export function shortSelector(selector: string): string {
  const parts = selector.split(" > ");
  const last = (parts[parts.length - 1] ?? selector).split(":nth-of-type")[0];
  const chars = [...last];
  return chars.length > 28 ? chars.slice(0, 28).join("") + "…" : last;
}

const MAX = 24;

function clip(words: string): string | null {
  const flat = words.split(/\s+/).filter(Boolean).join(" ");
  if (!flat) return null;
  const chars = [...flat];
  return chars.length > MAX ? chars.slice(0, MAX).join("").trimEnd() + "…" : flat;
}

const unescapeHtml = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const KINDS: Record<string, string> = {
  h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading",
  button: "button", a: "link", img: "image", picture: "image", svg: "icon",
  input: "field", textarea: "field", select: "field", ul: "list", ol: "list", li: "list item",
  nav: "navigation", header: "header", footer: "footer", form: "form", video: "video", table: "table",
};

/** What a person would call the element: its words, else what it's labelled as
 *  (a placeholder, alt text), else what kind of thing it is; the selector last. */
export function elementName(a: Annotation): string {
  if (a.scope === "area") return "Area";
  if (a.scope === "screen") return a.screen ? `${a.screen.name} screen` : "Whole screen";
  const words = clip(a.text ?? "");
  if (words) return words;
  const open = a.html.split(">")[0] ?? "";
  for (const name of ["aria-label", "placeholder", "alt", "title", "value"]) {
    const key = ` ${name}="`;
    const at = open.indexOf(key);
    if (at < 0) continue;
    const rest = open.slice(at + key.length);
    const end = rest.indexOf('"');
    if (end < 0) continue;
    const named = clip(unescapeHtml(rest.slice(0, end)));
    if (named) return named;
  }
  const parts = a.selector.split(" > ");
  const tag = (parts[parts.length - 1] ?? "").split(/[.#:[]/)[0].toLowerCase();
  return KINDS[tag] ?? shortSelector(a.selector);
}

const localPath = (url: string): string | null => {
  const m = url.match(/^(?:chat:\/\/files|http:\/\/chat\.files|file:\/\/)([^?#]*)/);
  if (!m) return null;
  try {
    const path = decodeURIComponent(m[1]);
    return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
  } catch {
    return null;
  }
};

export function annotationChip(note: Note, root: string | null | undefined): Chip {
  const a = note.annotation;
  const element = shortSelector(a.selector);
  const label = `${note.n} ${elementName(a)}`;
  // All of it, on one line: the chip shows it on hover, in the composer and once sent.
  const flat = a.comment.split(/\s+/).filter(Boolean).join(" ");
  const said = [...flat].length > 500 ? [...flat].slice(0, 500).join("") + "…" : flat;
  const reference = a.screen ? `Annotation ${note.n} on ${a.screen.name} › ${element} — ${said}` : `Annotation ${note.n} on ${element} — ${said}`;
  let body: string;
  if (a.screen) {
    const path = localPath(a.url);
    const file = path ? sentPath(path, root) : a.screen.file;
    body = `\n\nAnnotation ${note.n} on the “${a.screen.name}” screen (${file}) of the canvas “${a.screen.canvas}”`;
  } else {
    body = `\n\nAnnotation ${note.n} on ${a.url}`;
    if (a.title.trim()) body += ` (“${a.title.trim()}”)`;
  }
  const quoted = a.comment
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
  body += `\n${quoted}\n`;
  if (a.scope === "area") body += "\nAbout an area dragged out over the page, not one element: the box below is the area, and the element is the smallest one holding it.";
  if (a.scope === "screen") body += "\nAbout the screen as a whole, not one element in it.";
  body += `\nElement: \`${a.selector}\``;
  if (a.source) body += `\nSource: ${a.source}`;
  const r = (n: number) => Math.round(n).toFixed(0);
  body += `\nBox: ${r(a.rect.width)}×${r(a.rect.height)} at (${r(a.rect.x)}, ${r(a.rect.y)}) in a ${r(a.viewport.width)}×${r(a.viewport.height)} ${a.screen ? "screen" : "viewport"}`;
  const styles = Object.entries(a.styles ?? {})
    .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
    .filter(([, v]) => v && !["none", "normal", "auto", "0px", "static", "1"].includes(v))
    .map(([k, v]) => `${k}: ${v}`);
  if (styles.length) body += `\nStyles: ${styles.join("; ")}`;
  body += `\n${codeBlock("html", a.html)}`;
  if (note.image) body += `\nHow it looks: ${sentPath(note.image, null)}`;
  body += "\n\n";
  return { label, sent: body, reference, icon: iconPath("crosshair"), image: note.image };
}
