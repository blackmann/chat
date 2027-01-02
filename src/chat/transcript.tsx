// The transcript as a list that lays out only the rows in view and a little
// around them (chat.rs's `Transcript`), so a long thread costs no more than a
// short one. Rows are measured as they draw and remembered, so only rows that
// change measure again, and a row above the view changing size doesn't move
// what's read. Pinned to the end, the view follows output as it streams; any
// scroll up lets go, and reaching the end again takes hold. Where a thread was
// left is remembered for as long as the app runs.
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { rowKey, type Row } from "./model";
import { Scrubber, type Sent } from "./scrubber";

/** Where the transcript is left, by scope, and each row's height. */
const places = new Map<string, { key: string; offset: number }>();
const heightsByScope = new Map<string, Map<string, number>>();

/** A guess for rows not drawn yet. */
const ESTIMATE = 56;
/** How far past the view rows are drawn. */
const OVERSCAN = 700;
/** How tall the fades are where the thread runs under the title or the composer. */
const FADE = 48;
/** A message sent moves the thread up to make room: how long that takes, and how long after sending it's looked for. */
const GLIDE = 280;
const GLIDE_WAIT = 800;
/** How far below the top a message gone to shows, clear of the fade; and how
 *  long it's held there while the rows round it are measured. */
const AIM_GAP = 32;
const AIM_HOLD = 400;
export const FOOTER = "footer";

export interface TranscriptHandle {
  scroller(): HTMLDivElement | null;
  /** Bring row `index` to the top of the view, letting go of the end. */
  scrollToRow(index: number): void;
  /** Move the view by `dy`, letting go of the end. */
  scrollBy(dy: number): void;
  /** Stop following the end. */
  release(): void;
  following(): boolean;
  /** Pin to the end again. */
  follow(): void;
  /** Whether row `index` is drawn now. */
  drawn(index: number): boolean;
}

interface Props {
  scope: string;
  rows: Row[];
  renderRow: (row: Row, index: number) => ReactNode;
  footer: ReactNode;
  handle?: Ref<TranscriptHandle>;
  /** After every draw and measure: marks over the text are put back. */
  onLayout?: () => void;
  /** The person's messages, to go to from the scrubber; none for no scrubber. */
  sent?: Sent[];
  /** The view follows the end of a new thread unless it was left elsewhere. */
  className?: string;
}

export function Transcript({ scope, rows, renderRow, footer, handle, onLayout, sent }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const heights = useMemo(() => {
    let map = heightsByScope.get(scope);
    if (!map) heightsByScope.set(scope, (map = new Map()));
    return map;
  }, [scope]);
  const keys = useMemo(() => [...rows.map(rowKey), FOOTER], [rows]);
  const [version, setVersion] = useState(0);
  const saved = places.get(scope);
  const follow = useRef(!saved);
  const [viewport, setViewport] = useState(0);
  const [top, setTop] = useState(0);
  const [pin, setPin] = useState<number | null>(null);
  const lastTop = useRef(0);
  const restore = useRef(saved ?? null);
  // A message gone to, held in place until the rows round it have their sizes.
  const aim = useRef<{ key: string; until: number } | null>(null);
  const takeAim = useCallback(() => {
    const el = scroller.current;
    if (!el || !aim.current) return;
    const { keys, offsets } = latest.current;
    const at = keys.indexOf(aim.current.key);
    if (at < 0 || performance.now() > aim.current.until) {
      aim.current = null;
      return;
    }
    const to = Math.max(0, Math.min(offsets[at] - AIM_GAP, el.scrollHeight - el.clientHeight));
    if (Math.abs(el.scrollTop - to) > 1) el.scrollTop = to;
    lastTop.current = el.scrollTop;
    setTop(el.scrollTop);
  }, []);

  // Each row's top, from what's measured and guesses for the rest.
  const offsets = useMemo(() => {
    const out = new Float64Array(keys.length + 1);
    for (let i = 0; i < keys.length; i++) out[i + 1] = out[i] + (heights.get(keys[i]) ?? ESTIMATE);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, version, heights]);
  const total = offsets[keys.length];

  const latest = useRef({ keys, offsets });
  latest.current = { keys, offsets };

  // Where to draw from: the end while following, else where the view is.
  let viewTop = top;
  if (restore.current) {
    const at = keys.indexOf(restore.current.key);
    if (at >= 0) viewTop = offsets[at] + restore.current.offset;
  } else if (follow.current) viewTop = Math.max(0, total - viewport);
  const height = viewport || 800;
  let start = upper(offsets, viewTop - OVERSCAN);
  let end = Math.min(keys.length, upper(offsets, viewTop + height + OVERSCAN) + 1);
  if (pin !== null && pin < keys.length) {
    start = Math.min(start, pin);
    end = Math.max(end, pin + 1);
  }

  // Read by the handle, which stays the same one: made anew as rows came and
  // went, it was let go just as `onLayout` ran, and that draw's marks were missed.
  const drawnRows = useRef({ start, end });
  drawnRows.current = { start, end };

  // Sending brings the message in under the thread, which glides up rather
  // than jumping: drawn where it was, then eased to where the end now is.
  const shownTop = useRef(0);
  const glideUntil = useRef(0);
  const glide = useCallback((el: HTMLElement) => {
    const moved = el.scrollTop - shownTop.current;
    shownTop.current = el.scrollTop;
    const rows = content.current;
    if (!moved || !rows || !follow.current || performance.now() > glideUntil.current) return;
    // Coming back from far up is a jump, as ever.
    if (Math.abs(moved) > el.clientHeight || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The composer empties and the message lands a moment apart: carry on from where the last move had got to.
    const from = moved + new DOMMatrix(getComputedStyle(rows).transform).m42;
    rows.getAnimations().forEach((a) => a.cancel());
    rows.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: GLIDE, easing: "cubic-bezier(0.25, 1, 0.5, 1)" }).onfinish = () => laidOut.current?.();
  }, []);
  // Marks over the text are placed by where it's drawn: again once it's still.
  const laidOut = useRef(onLayout);
  laidOut.current = onLayout;

  const pinEnd = useCallback(() => {
    const el = scroller.current;
    if (el && follow.current) {
      // Only when it's off the end: a write while the trackpad is still
      // scrolling fights WebKit's own scrolling, and the view jumps.
      if (el.scrollHeight - el.clientHeight - el.scrollTop > 1) el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      glide(el);
    }
  }, [glide]);

  // Rows measured as they draw; one above the view that changes size moves the view with it.
  const observer = useMemo(
    () =>
      new ResizeObserver((entries) => {
        const el = scroller.current;
        let changed = false;
        let shift = 0;
        for (const entry of entries) {
          const row = entry.target as HTMLElement;
          const key = row.dataset.key!;
          const h = entry.borderBoxSize?.[0]?.blockSize ?? row.getBoundingClientRect().height;
          const old = heights.get(key);
          if (old === h) continue;
          heights.set(key, h);
          changed = true;
          if (el && !follow.current && row.offsetTop < el.scrollTop) shift += h - (old ?? ESTIMATE);
        }
        if (!changed) return;
        if (el && shift) {
          el.scrollTop += shift;
          lastTop.current = el.scrollTop;
        }
        pinEnd();
        setVersion((v) => v + 1);
      }),
    [heights, pinEnd],
  );
  useEffect(() => () => observer.disconnect(), [observer]);

  const observe = useCallback(
    (el: HTMLDivElement | null) => {
      if (!el) return;
      observer.observe(el);
      return () => observer.unobserve(el);
    },
    [observer],
  );

  // The view's own size.
  useLayoutEffect(() => {
    const el = scroller.current!;
    const sized = new ResizeObserver(() => {
      setViewport(el.clientHeight);
      pinEnd();
    });
    sized.observe(el);
    setViewport(el.clientHeight);
    return () => sized.disconnect();
  }, [pinEnd]);

  // After every draw: back to where the thread was left, or at the end.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (restore.current) {
      const at = keys.indexOf(restore.current.key);
      if (at >= 0) {
        el.scrollTop = offsets[at] + restore.current.offset;
        lastTop.current = el.scrollTop;
        setTop(el.scrollTop);
      } else follow.current = true;
      restore.current = null;
    } else if (aim.current) takeAim();
    else pinEnd();
    onLayout?.();
  });

  // Where this thread is left, for coming back to it. From the last scroll
  // seen, not the scroller: by now its ref is gone, and a hidden pane's reads 0.
  useEffect(
    () => () => {
      if (follow.current) {
        places.delete(scope);
        return;
      }
      const { keys, offsets } = latest.current;
      const at = Math.min(keys.length - 1, Math.max(0, upper(offsets, lastTop.current)));
      places.set(scope, { key: keys[at], offset: lastTop.current - offsets[at] });
    },
    [scope],
  );

  // A selection being made keeps its first row drawn while the view moves away from it.
  useEffect(() => {
    const onChange = () => {
      const s = document.getSelection();
      if (!s || s.isCollapsed || !scroller.current?.contains(s.anchorNode)) setPin(null);
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, []);

  useImperativeHandle(
    handle,
    () => ({
      scroller: () => scroller.current,
      scrollToRow(index) {
        const el = scroller.current;
        if (!el) return;
        aim.current = null;
        follow.current = false;
        el.scrollTop = latest.current.offsets[Math.max(0, Math.min(index, latest.current.keys.length - 1))];
        lastTop.current = el.scrollTop;
        setTop(el.scrollTop);
      },
      scrollBy(dy) {
        const el = scroller.current;
        if (!el) return;
        follow.current = false;
        el.scrollTop += dy;
        lastTop.current = el.scrollTop;
        setTop(el.scrollTop);
      },
      release() {
        follow.current = false;
      },
      following: () => follow.current,
      follow() {
        aim.current = null;
        follow.current = true;
        glideUntil.current = 0;
        pinEnd();
        glideUntil.current = performance.now() + GLIDE_WAIT;
        setVersion((v) => v + 1);
      },
      drawn: (index) => index >= drawnRows.current.start && index < drawnRows.current.end,
    }),
    [pinEnd],
  );

  const el = scroller.current;
  const above = el ? el.scrollTop : 0;
  // The message being read under: the last whose top is at or above where one gone to is put.
  let current = -1;
  if (sent) {
    if (follow.current) current = sent.length - 1;
    else for (let i = 0; i < sent.length && offsets[sent[i].row] <= viewTop + AIM_GAP + 1; i++) current = i;
  }
  const below = el && !follow.current ? Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop) : 0;

  return (
    <div className="chat-transcript">
      <div
        ref={scroller}
        className="chat-scroller"
        onWheel={(e) => {
          aim.current = null;
          if (e.deltaY < 0) follow.current = false;
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
          // Any scroll up lets go of the end; reaching it again takes hold.
          // Near the end only for what's guessed of the rows below: not the end yet.
          if (aim.current && performance.now() > aim.current.until) aim.current = null;
          if (atEnd && !aim.current) follow.current = true;
          else if (el.scrollTop < lastTop.current - 1) follow.current = false;
          lastTop.current = el.scrollTop;
          glide(el);
          setTop(el.scrollTop);
        }}
        onMouseDown={(e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>("[data-row]");
          if (row && e.button === 0) setPin(Number(row.dataset.row));
        }}
      >
        {/* Clipped, so rows drawn lower as they glide don't make the thread longer. */}
        <div className="chat-rows-clip">
          <div ref={content} className="chat-rows" style={{ paddingTop: offsets[start], paddingBottom: total - offsets[end] }}>
            {keys.slice(start, end).map((key, n) => {
              const i = start + n;
              const row = rows[i];
              return (
                <div
                  key={key}
                  ref={observe}
                  className="chat-row"
                  data-key={key}
                  data-row={i}
                  data-block={row && row.kind === "block" ? row.index : undefined}
                >
                  <div className="chat-column" data-first={i === 0 || undefined} data-footer={!row || undefined}>
                    {row ? renderRow(row, i) : footer}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="scroll-fade chat-fade" data-edge="top" style={{ opacity: Math.min(1, above / FADE) }} />
      <div className="scroll-fade chat-fade" data-edge="bottom" style={{ opacity: Math.min(1, below / FADE) }} />
      {sent && sent.length > 1 && total > height && (
        <Scrubber
          sent={sent}
          current={current}
          onPick={(row) => {
            follow.current = false;
            aim.current = { key: keys[row], until: performance.now() + AIM_HOLD };
            takeAim();
          }}
        />
      )}
    </div>
  );
}

/** The first row whose bottom is past `y`. */
function upper(offsets: Float64Array, y: number): number {
  let lo = 0;
  let hi = offsets.length - 2;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
