// The scrubber: a mark for each message the person sent, down the middle left
// of the transcript. Resting on one shows how the message starts; a press goes
// to it, and dragging goes through them.
import { useLayoutEffect, useRef, useState } from "react";
import type { Block } from "../ipc";
import { clock, userOf, type Row } from "./model";

/** A message the person sent, and the row it shows as. */
export interface Sent {
  row: number;
  text: string;
  at: number | null;
}

/** How much of a message a preview keeps. */
const SHOWN = 180;
/** The most room a mark takes; many share what there is. */
const PITCH = 12;
/** How long each mark is by how far it is from the pointer's; the rest are the last. */
const LENGTHS = [16, 12, 9, 7];
/** How near the transcript's top or bottom the preview comes. */
const EDGE = 8;
/** The widest the preview is, and the room kept either side of it. */
const WIDEST = 300;
const ASIDE = 26;

export function sentRows(rows: Row[], blocks: Block[]): Sent[] {
  const out: Sent[] = [];
  rows.forEach((row, i) => {
    const m = row.kind === "block" ? userOf(blocks[row.index]) : null;
    if (m && m.from === "Person") out.push({ row: i, text: m.text, at: m.at });
  });
  return out;
}

/** How a message starts, as plain text: chips and links by their names, and
 *  what it quotes left out when it says something itself. */
export function excerpt(text: string): string {
  const own = text.replace(/^ {0,3}>.*$/gm, "");
  const plain = (own.trim() ? own : text)
    .replace(/^ {0,3}(?:>\s?)+/gm, "")
    .replace(/^\s*(?:```|~~~).*$/gm, "")
    .replace(/!?\[((?:\\.|[^\]\\])*)\]\((?:<[^>]*>|[^()\s]*)\)/g, "$1")
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\*\*|`/g, "")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...plain];
  return chars.length > SHOWN ? `${chars.slice(0, SHOWN).join("").trimEnd()}…` : plain;
}

export function Scrubber({ sent, current, onPick }: { sent: Sent[]; current: number; onPick: (row: number) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const preview = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState<number | null>(null);
  const scrubbing = useRef(false);
  // The thread may have changed under the pointer.
  const near = over === null ? null : Math.min(over, sent.length - 1);

  const markAt = (y: number) => {
    const box = strip.current!.getBoundingClientRect();
    return Math.max(0, Math.min(sent.length - 1, Math.floor(((y - box.top) / box.height) * sent.length)));
  };

  // Level with its mark, kept inside the transcript, and sized for what it
  // says: set outright, so it eases from one message's place and size to the next's.
  useLayoutEffect(() => {
    const el = preview.current;
    const marks = strip.current;
    if (!el || !marks || near === null) return;
    const view = marks.offsetParent as HTMLElement;
    const text = inner.current!;
    text.style.maxWidth = `${Math.min(WIDEST, view.clientWidth - 2 * ASIDE) - 2}px`;
    // Its border is beyond what's in it.
    const width = Math.ceil(text.getBoundingClientRect().width) + 2;
    const height = text.offsetHeight + 2;
    const middle = marks.offsetTop - marks.offsetHeight / 2 + ((near + 0.5) / sent.length) * marks.offsetHeight;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
    el.style.top = `${Math.max(EDGE, Math.min(middle - height / 2, view.clientHeight - EDGE - height))}px`;
  });

  const shown = near === null ? null : sent[near];
  return (
    <>
      <div
        ref={strip}
        className="chat-scrubber"
        aria-label="Your messages"
        style={{ height: sent.length * PITCH }}
        onPointerMove={(e) => {
          const at = markAt(e.clientY);
          if (at === near) return;
          setOver(at);
          if (scrubbing.current) onPick(sent[at].row);
        }}
        onPointerLeave={() => {
          if (!scrubbing.current) setOver(null);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          scrubbing.current = true;
          const at = markAt(e.clientY);
          setOver(at);
          onPick(sent[at].row);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // A pointer gone already: it was only a press.
          }
        }}
        // The composer keeps the caret, and no text is picked.
        onMouseDown={(e) => e.preventDefault()}
        onLostPointerCapture={(e) => {
          scrubbing.current = false;
          if (!e.currentTarget.matches(":hover")) setOver(null);
        }}
        onPointerUp={() => {
          scrubbing.current = false;
        }}
      >
        {sent.map((m, i) => (
          <span key={m.row} className="chat-scrubber-mark" data-current={i === current || undefined} data-near={i === near || undefined}>
            <span style={{ width: LENGTHS[near === null ? LENGTHS.length - 1 : Math.min(Math.abs(i - near), LENGTHS.length - 1)] }} />
          </span>
        ))}
      </div>
      {shown && (
        <div ref={preview} className="chat-scrubber-preview" role="tooltip">
          <div ref={inner} className="chat-scrubber-said">
            <div className="chat-scrubber-text">{excerpt(shown.text) || "Attachment"}</div>
            {shown.at !== null && <div className="chat-scrubber-time">{clock(shown.at)}</div>}
          </div>
        </div>
      )}
    </>
  );
}
