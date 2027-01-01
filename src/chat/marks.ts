// Marks over the transcript's text, drawn with the CSS Custom Highlight API
// so the text itself is never touched: find matches, a search result flashed,
// quotes commented on (rose, with a flag at their end) and the quote being
// commented on (blue). Positions come from the Markdown's data attributes
// (src/markdown/offsets.ts): a row's `data-block`, then each `[data-md-block]`.
import { blockOf, blockText, textOffset, textRange } from "../markdown";
import { findAll } from "./model";
import type { Span, SpanEnd } from "./quotes";

/** The drawn row for transcript block `block`. */
export function rowOf(root: ParentNode, block: number): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-block="${block}"]`);
}

/** A row's Markdown blocks, in order: those of its first Markdown root. */
export function partsOf(row: Element): HTMLElement[] {
  const md = row.querySelector("[data-md]");
  if (!md) return [];
  return [...md.querySelectorAll<HTMLElement>("[data-md-block]")].filter((b) => b.closest("[data-md]") === md);
}

/** Where `needle` (lowercase) shows in a drawn row, in reading order. */
export function matchesIn(row: Element, needle: string): Range[] {
  const out: Range[] = [];
  for (const part of partsOf(row)) {
    for (const [s, e] of findAll(blockText(part), needle)) {
      const r = textRange(part, s, e);
      if (r) out.push(r);
    }
  }
  return out;
}

/** The parts of a drawn row holding `needle`. */
export function partsHolding(row: Element, needle: string): HTMLElement[] {
  return partsOf(row).filter((p) => findAll(blockText(p), needle).length > 0);
}

const before = (a: SpanEnd, b: SpanEnd) => a[0][0] - b[0][0] || a[0][1] - b[0][1] || a[1] - b[1];

/** The drawn ranges a span covers. */
export function spanRanges(root: ParentNode, span: Span): Range[] {
  let [start, end] = span;
  if (before(end, start) < 0) [start, end] = [end, start];
  const out: Range[] = [];
  for (let block = start[0][0]; block <= end[0][0]; block++) {
    const row = rowOf(root, block);
    if (!row) continue;
    partsOf(row).forEach((part, m) => {
      const here: SpanEnd = [[block, m], 0];
      const length = blockText(part).length;
      if (before([[block, m], length], start) < 0 || before(here, end) > 0) return;
      const from = block === start[0][0] && m === start[0][1] ? start[1] : 0;
      const to = block === end[0][0] && m === end[0][1] ? end[1] : length;
      const r = from < to ? textRange(part, Math.min(from, length), Math.min(to, length)) : null;
      if (r) out.push(r);
    });
  }
  return out;
}

/** Where part `part` sits as a span end: its row's block and its place there. */
function endOf(part: HTMLElement): [number, number] | null {
  const row = part.closest<HTMLElement>("[data-block]");
  if (!row) return null;
  const m = partsOf(row).indexOf(part);
  return m < 0 ? null : [Number(row.dataset.block), m];
}

/** The selection in `root` as a span, its end moved back off the start of a part. */
export function selectionSpan(root: Element, range: Range): Span | null {
  const parts = [...root.querySelectorAll<HTMLElement>("[data-block] [data-md-block]")].filter((p) => endOf(p) && range.intersectsNode(p));
  if (!parts.length) return null;
  const first = parts[0];
  const last = parts[parts.length - 1];
  const startIn = first.contains(range.startContainer) || first === range.startContainer;
  const endIn = last.contains(range.endContainer) || last === range.endContainer;
  const start: SpanEnd = [endOf(first)!, startIn ? textOffset(first, range.startContainer, range.startOffset) : 0];
  let end: SpanEnd = [endOf(last)!, endIn ? textOffset(last, range.endContainer, range.endOffset) : blockText(last).length];
  if (end[1] === 0 && parts.length > 1) {
    const prev = parts[parts.length - 2];
    end = [endOf(prev)!, blockText(prev).length];
  }
  return [start, end];
}

/** Whether a selection range lies in the transcript's text. */
export function inTranscript(root: Element, range: Range): boolean {
  return root.contains(range.commonAncestorContainer) && (!!blockOf(range.startContainer) || !!blockOf(range.endContainer) || root.querySelector("[data-md-block]") !== null);
}

// ── Painting ────────────────────────────────────────────────────────────────

type Registry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (): Registry | null => (typeof CSS !== "undefined" && "highlights" in CSS ? (CSS as unknown as { highlights: Registry }).highlights : null);
const HighlightCtor = (): (new (...ranges: Range[]) => { priority: number }) | null =>
  typeof window !== "undefined" && "Highlight" in window ? (window as unknown as { Highlight: new (...r: Range[]) => { priority: number } }).Highlight : null;

/** Draw `ranges` as highlight `name` (see chat.css), above those of lower `priority`. */
export function paint(name: string, ranges: Range[], priority = 0) {
  const reg = registry();
  const H = HighlightCtor();
  if (!reg || !H) return;
  if (!ranges.length) {
    reg.delete(name);
    return;
  }
  const h = new H(...ranges);
  h.priority = priority;
  reg.set(name, h);
}

export const unpaint = (...names: string[]) => names.forEach((n) => registry()?.delete(n));

// The comment glyph on a quote's flag (core's message.svg).
const MESSAGE =
  '<svg viewBox="0 0 24 24" width="8" height="8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092a10 10 0 1 0-4.777-4.719"/></svg>';

/** A quote's end: a solid edge down its last line with a flag on top, flying right. Drawn into `layer`, placed against it. */
export function drawFlags(layer: HTMLElement, ends: Range[]) {
  const box = layer.getBoundingClientRect();
  const html: string[] = [];
  for (const range of ends) {
    const end = range.cloneRange();
    end.collapse(false);
    const rects = end.getClientRects();
    const rect = rects[rects.length - 1] ?? range.getClientRects()[range.getClientRects().length - 1];
    if (!rect) continue;
    const x = (rects.length ? rect.left : rect.right) - box.left;
    const y = rect.top - box.top;
    html.push(
      `<div class="chat-flag" style="left:${x}px;top:${y - 11}px;height:${rect.height + 11}px"><span class="chat-flag-cloth">${MESSAGE}</span></div>`,
    );
  }
  const next = html.join("");
  if (layer.innerHTML !== next) layer.innerHTML = next;
}
