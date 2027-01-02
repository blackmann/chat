// Comments on transcript text (comments.rs): a floating "Comment" button by a
// selection opens a box; what's written goes into the composer as a chip that
// quotes the selection, and the quote stays marked rose, with a flag at its
// end, while the chip is in the draft and, once sent, for as long as the
// message is there (its chip keeps where the quote is).
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Block, QueuedView, ThreadId } from "../ipc";
import { Icon, overlayRoot, useCover } from "../ui";
import { composerBus, useDraft } from "./bus";
import { drawFlags, paint, selectionSpan, spanRanges } from "./marks";
import { asSpan, commentChip, quoteChip, sentComments, type Span } from "./quotes";

/** Quotes put in a draft from here, by what their chip sends, marked while it stays there. */
const liveMarks: { thread: ThreadId; sent: string; span: Span }[] = [];

interface Pending {
  about: string;
  span: Span | null;
  /** Where the box was opened, for a quote that isn't drawn. */
  at: { x: number; y: number };
}

interface Props {
  thread: ThreadId;
  /** The transcript's scroller. */
  root: RefObject<HTMLElement | null>;
  /** Where flags are drawn. */
  layer: RefObject<HTMLElement | null>;
  blocks: Block[];
  queued: QueuedView[];
}

export interface Comments {
  /** The button or box, floating over everything. */
  overlay: React.ReactNode;
  /** After a draw: the quotes' marks put back. */
  paintMarks: () => void;
  /** ⌘L or the button: comment on what's selected. True when there was something. */
  open: () => boolean;
  /** Close the box (when `force`, even with something written). True when one was open. */
  close: (force: boolean) => boolean;
}

/** Where a floating piece goes: below the last line, above the first when that's out of view, else the view's corner. */
function anchorFor(rects: DOMRect[], view: DOMRect): { left: number; top: number; up: boolean; corner: boolean } {
  const visible = (y: number) => y >= view.top && y <= view.bottom;
  const last = rects[rects.length - 1];
  const first = rects[0];
  if (last && visible(last.bottom)) return { left: last.right, top: last.bottom + 6, up: false, corner: false };
  if (first && visible(first.top)) return { left: first.left, top: first.top - 6, up: true, corner: false };
  return { left: view.right - 16, top: view.bottom - 12, up: true, corner: true };
}

function rectsOf(ranges: Range[]): DOMRect[] {
  return ranges.flatMap((r) => [...r.getClientRects()]).filter((r) => r.width > 0 || r.height > 0);
}

export function useComments({ thread, root, layer, blocks, queued }: Props): Comments {
  const [selected, setSelected] = useState<Range | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [, redraw] = useState(0);
  const down = useRef(false);
  const draft = useDraft(thread);
  const latest = useRef({ pending, draft, blocks, queued });
  latest.current = { pending, draft, blocks, queued };

  // The selection, once the pointer lets go of it.
  useEffect(() => {
    const read = () => {
      const s = document.getSelection();
      const el = root.current;
      if (!s || s.isCollapsed || !s.rangeCount || !el || !el.contains(s.getRangeAt(0).commonAncestorContainer) || !s.toString().trim()) {
        setSelected(null);
        return;
      }
      if (!down.current) setSelected(s.getRangeAt(0).cloneRange());
    };
    const onDown = (e: MouseEvent) => {
      if (e.button === 0) down.current = true;
    };
    const onUp = () => {
      down.current = false;
      window.setTimeout(read, 0);
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("mouseup", onUp, true);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("mouseup", onUp, true);
    };
  }, [root]);

  // Floating pieces follow the text as it scrolls.
  useEffect(() => {
    const el = root.current;
    if (!el || (!selected && !pending)) return;
    const move = () => redraw((n) => n + 1);
    el.addEventListener("scroll", move, { passive: true });
    window.addEventListener("resize", move);
    return () => {
      el.removeEventListener("scroll", move);
      window.removeEventListener("resize", move);
    };
  }, [root, selected, pending]);

  const open = () => {
    const s = document.getSelection();
    const el = root.current;
    if (!s || s.isCollapsed || !s.rangeCount || !el) return false;
    const range = s.getRangeAt(0);
    if (!el.contains(range.commonAncestorContainer)) return false;
    const text = s.toString();
    if (!text.trim()) return false;
    const rect = range.getBoundingClientRect();
    setPending({ about: text, span: selectionSpan(el, range), at: { x: rect.left, y: rect.bottom } });
    s.removeAllRanges();
    setSelected(null);
    return true;
  };

  const close = (force: boolean) => {
    if (!latest.current.pending) return false;
    const written = (document.getElementById("chat-comment-text") as HTMLTextAreaElement | null)?.value.trim();
    if (force || !written) setPending(null);
    return true;
  };

  const submit = (text: string) => {
    const p = latest.current.pending;
    if (!p || !text.trim()) return;
    const chip = commentChip(quoteChip(p.about), p.about, text, p.span);
    // Marked while the chip stays in the draft; once sent, the message's chip keeps it marked.
    if (p.span) liveMarks.push({ thread, sent: chip.sent, span: p.span });
    setPending(null);
    // Only the chip goes in: the keys stay off the composer, as the old app left them.
    composerBus.insertChip(thread, chip);
  };

  const paintMarks = () => {
    const el = root.current;
    if (!el) return;
    const { pending, draft, blocks, queued } = latest.current;
    const spans: Span[] = liveMarks.filter((m) => m.thread === thread && draft.chips.some((c) => c.sent === m.sent)).map((m) => m.span);
    const texts = [
      ...blocks.flatMap((b) => (typeof b === "object" && "User" in b ? [b.User.text] : [])),
      ...queued.map((q) => q.shown),
    ];
    for (const text of texts) for (const c of sentComments(text)) {
      const span = asSpan(c.span);
      if (span) spans.push(span);
    }
    const quoted: Range[] = [];
    const ends: Range[] = [];
    for (const span of spans) {
      const ranges = spanRanges(el, span);
      quoted.push(...ranges);
      const endRow = el.querySelector(`[data-block="${span[1][0][0]}"]`);
      if (ranges.length && endRow) ends.push(ranges[ranges.length - 1]);
    }
    paint("chat-quote", quoted, 0);
    paint("chat-quote-live", pending?.span ? spanRanges(el, pending.span) : [], 1);
    if (layer.current) drawFlags(layer.current, ends);
  };

  // Marks follow the draft's chips as they come and go.
  useLayoutEffect(paintMarks);

  const view = root.current?.getBoundingClientRect();
  let overlay: React.ReactNode = null;
  if (view && pending) {
    const rects = pending.span && root.current ? rectsOf(spanRanges(root.current, pending.span)) : [];
    const at = rects.length ? anchorFor(rects, view) : { left: pending.at.x, top: pending.at.y + 6, up: false, corner: false };
    overlay = createPortal(<CommentBox at={at} onSubmit={submit} onClose={close} />, overlayRoot());
  } else if (view && selected) {
    const at = anchorFor(rectsOf([selected]), view);
    overlay = createPortal(<CommentButton at={at} onClick={open} />, overlayRoot());
  }
  return { overlay, paintMarks, open, close };
}

type At = { left: number; top: number; up: boolean; corner: boolean };

/** Kept inside the window, 8px in from its edges. */
function placed(at: At, width: number, height: number) {
  let left = at.corner ? at.left - width : at.left;
  let top = at.up ? at.top - height : at.top;
  left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
  top = Math.max(8, Math.min(top, window.innerHeight - height - 8));
  return { left, top };
}

function useSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setSize((s) => (s.width === el.offsetWidth && s.height === el.offsetHeight ? s : { width: el.offsetWidth, height: el.offsetHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

function CommentButton({ at, onClick }: { at: At; onClick: () => void }) {
  const el = useRef<HTMLButtonElement>(null);
  useCover(el);
  const size = useSize(el);
  return (
    <button
      ref={el}
      type="button"
      className="chat-comment-button"
      data-testid="add-selection"
      style={{ ...placed(at, size.width, size.height), visibility: size.width ? undefined : "hidden" }}
      onMouseDown={(e) => {
        // Keeps the selection: it's what the comment is on.
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={onClick}
    >
      <Icon name="message" size={12} />
      Comment
    </button>
  );
}

export function CommentBox({ at, onSubmit, onClose }: { at: At; onSubmit: (text: string) => void; onClose: (force: boolean) => boolean }) {
  const el = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  useCover(el);
  const size = useSize(el);
  // Once it shows: WebKit won't focus what's still hidden for measuring.
  const shown = size.width > 0;
  useLayoutEffect(() => {
    if (shown) field.current?.focus();
  }, [shown]);
  // Clicking elsewhere lets an empty box go.
  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!el.current?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener("mousedown", away, true);
    return () => document.removeEventListener("mousedown", away, true);
  }, [onClose]);
  // From two rows to eight as it's written in.
  useLayoutEffect(() => {
    const f = field.current!;
    f.style.height = "auto";
    const line = parseFloat(getComputedStyle(f).lineHeight) || 18;
    f.style.height = `${Math.min(Math.max(f.scrollHeight, line * 2), line * 8)}px`;
  }, [text]);
  return (
    <div
      ref={el}
      className="chat-comment-box"
      data-testid="comment-box"
      style={{ ...placed(at, size.width, size.height), visibility: size.width ? undefined : "hidden" }}
      onMouseDown={(e) => {
        // A click anywhere in it is a click in its field.
        if (e.target !== field.current && !(e.target as HTMLElement).closest("button")) {
          e.preventDefault();
          field.current?.focus();
        }
      }}
    >
      <textarea
        id="chat-comment-text"
        ref={field}
        rows={2}
        value={text}
        placeholder="Add a comment…"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSubmit(text);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose(true);
          }
        }}
      />
      <div>
        <button type="button" className="chat-comment-add" onClick={() => onSubmit(text)}>
          Comment
        </button>
      </div>
    </div>
  );
}
