// Finding text in the thread showing (find.rs): ⌘F opens a bar over the
// transcript's corner; matches are marked where they're drawn and stepped
// through with ↵ and ⇧↵ (⌘G, ⇧⌘G), the current one brought a third of the
// way down. A row not drawn yet is searched in its own text, and scrolled to
// when stepped to. And a search result's paragraph, brought into view and lit
// for a moment (`revealParagraph`).
import { useEffect, useRef } from "react";
import type { Block, ThreadId } from "../ipc";
import { Button, keys } from "../ui";
import { matchesIn, paint, partsHolding, rowOf, unpaint } from "./marks";
import { findAll, searchable, type Row } from "./model";
import type { TranscriptHandle } from "./transcript";

/** How near the view's edges the current match may sit before it's moved to a third of the way down. */
const MARGIN = 48;
/** Draws to wait for a match's row to be drawn once it's scrolled to. */
const FRAMES = 6;

/** One match: its block and which of the block's matches it is. */
export type Hit = [block: number, nth: number];

export interface FindState {
  open: boolean;
  query: string;
  current: Hit | null;
  /** The match on its way into view, with draws left to wait for it. */
  target: { hit: Hit; frames: number } | null;
}

export const closedFind = (): FindState => ({ open: false, query: "", current: null, target: null });

/** Every match in reading order: drawn rows as drawn, the rest in their text. Folded runs aren't searched. */
export function hits(root: HTMLElement | null, rows: Row[], blocks: Block[], needle: string): Hit[] {
  if (!needle.trim()) return [];
  const out: Hit[] = [];
  for (const row of rows) {
    if (row.kind !== "block") continue;
    const drawn = root && rowOf(root, row.index);
    const n = drawn ? matchesIn(drawn, needle).length : (() => {
      const text = searchable(blocks[row.index]);
      return text ? findAll(text, needle).length : 0;
    })();
    for (let nth = 0; nth < n; nth++) out.push([row.index, nth]);
  }
  return out;
}

const same = (a: Hit | null, b: Hit | null) => !!a && !!b && a[0] === b[0] && a[1] === b[1];

/** Which of `all` the bar counts from: the one on its way, else the lit one. */
export function currentIndex(find: FindState, all: Hit[]): number {
  const at = find.target?.hit ?? find.current;
  return all.findIndex((h) => same(h, at));
}

/** The range of hit `hit` in its drawn row. */
function rangeOf(root: HTMLElement, [block, nth]: Hit, needle: string): Range | null {
  const row = rowOf(root, block);
  if (!row) return null;
  const all = matchesIn(row, needle);
  return all[nth] ?? all[all.length - 1] ?? null;
}

/** Move `y` (a point on screen) a third of the way down the view. */
export function toThird(handle: TranscriptHandle, y: number) {
  const el = handle.scroller();
  if (!el) return;
  const view = el.getBoundingClientRect();
  handle.scrollBy(y - (view.top + view.height / 3));
}

/**
 * After a draw: mark the matches, and light the one aimed at once its row is
 * drawn, scrolling it into view. Says the state to keep (unchanged when equal).
 */
export function resolveFind(find: FindState, root: HTMLElement, handle: TranscriptHandle, rows: Row[]): FindState {
  const needle = find.query.toLowerCase();
  if (!find.open || !needle.trim()) {
    unpaint("chat-find", "chat-find-current");
    return find;
  }
  let next = find;
  if (find.target) {
    const { hit, frames } = find.target;
    const range = rangeOf(root, hit, needle);
    if (range) {
      next = { ...find, current: hit, target: null };
      const rect = range.getBoundingClientRect();
      const view = handle.scroller()!.getBoundingClientRect();
      if (rect.top < view.top + MARGIN || rect.bottom > view.bottom - MARGIN) toThird(handle, rect.top);
    } else if (frames > 0) {
      const index = rows.findIndex((r) => r.kind === "block" && r.index === hit[0]);
      if (index >= 0) handle.scrollToRow(index);
      next = { ...find, target: { hit, frames: frames - 1 } };
    } else next = { ...find, target: null };
  }
  const all: Range[] = [];
  let current: Range | null = null;
  for (const row of root.querySelectorAll<HTMLElement>("[data-block]")) {
    const block = Number(row.dataset.block);
    matchesIn(row, needle).forEach((r, nth) => {
      if (next.current && next.current[0] === block && next.current[1] === nth) current = r;
      else all.push(r);
    });
  }
  paint("chat-find", all, 1);
  paint("chat-find-current", current ? [current] : [], 2);
  return next;
}

/** Aim at `hit`: lit once drawn; one out of view lets go of the end as it's brought in. */
export function aim(find: FindState, hit: Hit | null, root: HTMLElement | null, handle: TranscriptHandle | null): FindState {
  if (!hit) return { ...find, target: null };
  const range = root ? rangeOf(root, hit, find.query.toLowerCase()) : null;
  const el = handle?.scroller();
  if (range && el) {
    const rect = range.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    if (rect.top >= view.top + MARGIN && rect.bottom <= view.bottom - MARGIN) return { ...find, current: hit, target: null };
  }
  handle?.release();
  return { ...find, target: { hit, frames: FRAMES } };
}

/** The first match from the top of the view down, else the first. */
export function firstInView(all: Hit[], root: HTMLElement | null, handle: TranscriptHandle | null, rows: Row[], needle: string): Hit | null {
  const el = handle?.scroller();
  if (!root || !el) return all[0] ?? null;
  const top = el.getBoundingClientRect().top;
  const topRow = [...root.querySelectorAll<HTMLElement>("[data-row]")].find((r) => r.getBoundingClientRect().bottom > top);
  const topIndex = topRow ? Number(topRow.dataset.row) : 0;
  const found = all.find((hit) => {
    const range = rangeOf(root, hit, needle);
    if (range) return range.getBoundingClientRect().top >= top;
    return rows.findIndex((r) => r.kind === "block" && r.index === hit[0]) > topIndex;
  });
  return found ?? all[0] ?? null;
}

export function step(find: FindState, all: Hit[], forward: boolean, root: HTMLElement | null, handle: TranscriptHandle | null): FindState {
  if (!all.length) return find;
  const at = currentIndex(find, all);
  const n = all.length;
  const next = at < 0 ? (forward ? 0 : n - 1) : forward ? (at + 1) % n : (at + n - 1) % n;
  return aim(find, all[next], root, handle);
}

interface BarProps {
  find: FindState;
  count: { at: number; n: number };
  onQuery: (query: string) => void;
  onStep: (forward: boolean) => void;
  onClose: () => void;
}

/** The bar floating over the transcript's top corner. */
export function FindBar({ find, count, onQuery, onStep, onClose }: BarProps) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [find.open]);
  const said = !find.query.trim() ? "" : count.n === 0 ? "No matches" : count.at >= 0 ? `${count.at + 1} of ${count.n}` : `${count.n} found`;
  return (
    <div className="chat-find" data-testid="thread-find">
      <span className="chat-find-glass">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
      </span>
      <input
        ref={input}
        className="chat-find-input"
        data-find-input
        value={find.query}
        spellCheck={false}
        autoComplete="off"
        placeholder="Find in thread"
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onStep(!e.shiftKey);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="chat-find-count">{said}</span>
      <Button variant="ghost" size="sm" icon="chevron-up" tooltip={`Previous match · ${keys("shift-enter")}`} onClick={() => onStep(false)} />
      <Button variant="ghost" size="sm" icon="chevron-down" tooltip={`Next match · ${keys("enter")}`} onClick={() => onStep(true)} />
      <Button variant="ghost" size="sm" icon="x" tooltip="Close · esc" onClick={onClose} />
    </div>
  );
}

// ── From a search result ────────────────────────────────────────────────────

interface Reveal {
  block: number;
  nth: number;
  needle: string;
  frames: number;
}
const reveals = new Map<ThreadId, Reveal>();
const revealListeners = new Set<(thread: ThreadId) => void>();

/**
 * Show thread `thread`'s block `block` at the `nth` paragraph holding `query`,
 * lit for a moment, as a content search result opens it. Waits for the
 * thread's chat to draw it; call after showing the thread.
 */
export function revealParagraph(thread: ThreadId, block: number, nth: number, query: string) {
  reveals.set(thread, { block, nth, needle: query.trim().toLowerCase(), frames: 6 });
  for (const l of revealListeners) l(thread);
}

export function onReveal(listener: (thread: ThreadId) => void): () => void {
  revealListeners.add(listener);
  return () => revealListeners.delete(listener);
}

export const hasReveal = (thread: ThreadId) => reveals.has(thread);

/** How long a flash holds, then how long it fades. */
const HOLD = 900;
const FADE = 900;
let flashFrame = 0;

/** Bring a pending search result into view and light it, once drawn. True while it waits. */
export function resolveReveal(thread: ThreadId, root: HTMLElement, handle: TranscriptHandle, rows: Row[]): boolean {
  const reveal = reveals.get(thread);
  if (!reveal) return false;
  const row = rowOf(root, reveal.block);
  if (!row) {
    const index = rows.findIndex((r) => r.kind === "block" && r.index === reveal.block);
    if (index < 0 || reveal.frames <= 0) {
      reveals.delete(thread);
      return false;
    }
    handle.scrollToRow(index);
    reveals.set(thread, { ...reveal, frames: reveal.frames - 1 });
    return true;
  }
  reveals.delete(thread);
  const holding = partsHolding(row, reveal.needle);
  const part = holding[reveal.nth] ?? holding[holding.length - 1] ?? row;
  toThird(handle, part.getBoundingClientRect().top);
  flash(matchesIn(part.closest("[data-block]") ?? row, reveal.needle).filter((r) => part.contains(r.startContainer)));
  return false;
}

/** Light `ranges` amber, hold, then fade out. */
function flash(ranges: Range[]) {
  cancelAnimationFrame(flashFrame);
  let style = document.getElementById("chat-flash-style") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "chat-flash-style";
    document.head.append(style);
  }
  const began = performance.now();
  paint("chat-flash", ranges, 3);
  const tick = () => {
    const t = performance.now() - began;
    const strength = t <= HOLD ? 1 : Math.max(0, 1 - (t - HOLD) / FADE);
    style!.textContent = `::highlight(chat-flash) { background-color: color-mix(in srgb, var(--amber) ${Math.round(strength * 60)}%, transparent); }`;
    if (strength > 0) flashFrame = requestAnimationFrame(tick);
    else unpaint("chat-flash");
  };
  tick();
}
