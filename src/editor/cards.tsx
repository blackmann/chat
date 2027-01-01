import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, Icon, Tooltip } from "../ui";
import { useCover } from "../ui/cover";
import { overlayRoot } from "../ui/overlays";
import { MARGIN } from "../ui/place";
import { highlight } from "./highlight";
import { ago, commitDate, hoverParts, shortSha } from "./text";
import type { BlameEntry } from "./types";

/*
 * The cards that float over code: what a language server says of a symbol,
 * and who last changed a line. Both sit by the pointer, kept inside the
 * window, and stay while the pointer crosses over to them.
 */

/** How long a card waits, once the pointer has left, for it to come back. */
export const CARD_GRACE = 300;

interface FloatingProps {
  at: { x: number; y: number };
  /** From the pointer to the card's corner. */
  offset: { x: number; y: number };
  className?: string;
  onEnter?: () => void;
  onLeave?: () => void;
  children: ReactNode;
}

export function FloatingCard({ at, offset, className = "", onEnter, onLeave, children }: FloatingProps) {
  const card = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useCover(card);
  useLayoutEffect(() => {
    const element = card.current!;
    const { offsetWidth: width, offsetHeight: height } = element;
    let left = at.x + offset.x;
    let top = at.y + offset.y;
    // Snapped inside the window; above the pointer when there's no room below.
    if (top + height > window.innerHeight - MARGIN) top = Math.max(MARGIN, at.y - height - 8);
    left = Math.max(MARGIN, Math.min(left, window.innerWidth - width - MARGIN));
    setPlace({ left, top });
  }, [at.x, at.y, offset.x, offset.y]);
  return createPortal(
    <div
      ref={card}
      className={`code-card ${className}`}
      style={{ left: place?.left ?? 0, top: place?.top ?? 0, opacity: place ? undefined : 0 }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      {children}
    </div>,
    overlayRoot(),
  );
}

/** A server's hover, in stacked pieces: code coloured in its language, prose as Markdown. */
export function HoverCardBody({ markdown, lang, renderMarkdown }: { markdown: string; lang: string; renderMarkdown?: (text: string) => ReactNode }) {
  return (
    <div className="hover-card-body selectable">
      {hoverParts(markdown).map((part, n) =>
        part.kind === "code" ? (
          <pre key={n} className="hover-card-code">
            {highlight(part.text, part.lang || lang)}
          </pre>
        ) : (
          <div key={n} className="hover-card-text">
            {renderMarkdown ? renderMarkdown(part.text) : <Prose text={part.text} />}
          </div>
        ),
      )}
    </div>
  );
}

/** Just enough Markdown for a hover's docs, when the app's renderer isn't given: paragraphs, `code`, **bold**, *italic*, links as their text. */
export function Prose({ text }: { text: string }) {
  return (
    <>
      {text.split(/\n\s*\n/).map((paragraph, n) => (
        <p key={n}>{inline(paragraph.replace(/\s*\n\s*/g, " "))}</p>
      ))}
    </>
  );
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_|\[([^\]]+)\]\([^)]*\)/g;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > at) out.push(text.slice(at, match.index));
    const [, code, strong, em1, em2, link] = match;
    const key = match.index;
    if (code !== undefined) out.push(<code key={key}>{code}</code>);
    else if (strong !== undefined) out.push(<strong key={key}>{strong}</strong>);
    else if (em1 !== undefined || em2 !== undefined) out.push(<em key={key}>{em1 ?? em2}</em>);
    else out.push(link);
    at = key + match[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

interface BlameCardProps {
  entry: BlameEntry;
  onOpenCommit?: (sha: string) => void;
  onCopy: (text: string) => void;
}

/** A commit, as the blame note's card shows it. */
export function BlameCardBody({ entry, onOpenCommit, onCopy }: BlameCardProps) {
  if (!entry.committed) return <div className="blame-card-summary blame-card-muted">Not committed yet</div>;
  const hash = (
    <span className="blame-card-sha" data-link={onOpenCommit ? "" : undefined} onClick={() => onOpenCommit?.(entry.sha)}>
      {shortSha(entry.sha)}
    </span>
  );
  return (
    <div className="blame-card-body">
      <div className="blame-card-row">
        <Icon name="commit" size={13} className="blame-card-icon" />
        {onOpenCommit ? <Tooltip content="Show in the commit graph">{hash}</Tooltip> : hash}
        <span className="blame-card-fill" />
        <Button variant="ghost" size="xs" icon="copy" tooltip="Copy full hash" onClick={() => onCopy(entry.sha)} />
      </div>
      <div className="blame-card-meta">
        <span className="blame-card-author">{entry.author}</span>
        {`${commitDate(entry.time)} · ${ago(Date.now() / 1000 - entry.time)}`}
      </div>
      <div className="blame-card-summary">{entry.summary}</div>
    </div>
  );
}
