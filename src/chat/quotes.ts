// Comments on transcript text, as chips (mentions.rs's quote and comment
// mentions), and where in the transcript a comment's quote is, so it stays
// marked. A span keeps the shape the GPUI app stored: [[[block, part], offset],
// [[block, part], offset]], where here `part` is the Markdown block index in
// that transcript block and `offset` its text offset (see src/markdown/offsets.ts).
import { commentFromReference, type Comment } from "../markdown";
import type { Chip } from "../ipc";

export type SpanEnd = [[number, number], number];
export type Span = [SpanEnd, SpanEnd];

/** The longest quote a comment keeps, for its hover card. */
export const ABOUT = 400;
const QUOTE_ICON = "app-icons/message.svg";

/** Text selected in the transcript, quoted. The chip shows how it starts. */
export function quoteChip(text: string): Chip {
  const SHOWN = 28;
  const first = text
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l) ?? "";
  let label = [...first].slice(0, SHOWN).join("");
  if ([...first].length > SHOWN || text.trim().split("\n").length > 1) label = `${label.trimEnd()}…`;
  const quoted = text
    .replace(/^\n+|\n+$/g, "")
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
  return { label: `\u201c${label}\u201d`, sent: `\n\n${quoted}\n\n`, reference: "quote", icon: QUOTE_ICON, image: null };
}

/** A comment as a chip's reference, escaped so a Markdown link target keeps it whole. */
export function commentReference(comment: Comment): string {
  const json = JSON.stringify(comment.span ? { about: comment.about, text: comment.text, span: comment.span } : { about: comment.about, text: comment.text });
  const keep = " -_.,:;!?'\"(){}=+*/#@$^~|";
  let out = "comment:";
  for (const b of new TextEncoder().encode(json)) {
    const c = String.fromCharCode(b);
    out += b < 128 && (/[A-Za-z0-9]/.test(c) || keep.includes(c)) ? c : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** `base` with `text` said about it: drawn the same, sending what it quotes and then the comment. */
export function commentChip(base: Chip, about: string, text: string, span: Span | null): Chip {
  let kept = about.trim();
  if ([...kept].length > ABOUT) kept = [...kept].slice(0, ABOUT).join("").trimEnd() + "…";
  const said = text.trim();
  const comment: Comment = { about: kept, text: said, ...(span && { span }) };
  return { ...base, sent: `${base.sent.trimEnd()}\n\n${said}\n\n`, reference: commentReference(comment) };
}

/** The comments in a sent message's chips: `[label](<chip:icon|comment:…>)`. */
export function sentComments(text: string): Comment[] {
  const out: Comment[] = [];
  for (let at = text.indexOf("|comment:"); at >= 0; at = text.indexOf("|comment:", at + 1)) {
    const rest = text.slice(at + 1);
    const end = rest.indexOf(">");
    if (end < 0) continue;
    const comment = commentFromReference(rest.slice(0, end));
    if (comment) out.push(comment);
  }
  return out;
}

/** A span as stored, if it's one. */
export function asSpan(value: unknown): Span | null {
  const end = (v: unknown): v is SpanEnd =>
    Array.isArray(v) && v.length === 2 && Array.isArray(v[0]) && v[0].length === 2 && v[0].every((n) => typeof n === "number") && typeof v[1] === "number";
  return Array.isArray(value) && value.length === 2 && end(value[0]) && end(value[1]) ? (value as Span) : null;
}
