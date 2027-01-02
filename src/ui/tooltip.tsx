import { cloneElement, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useCover } from "./cover";
import { keys as spell } from "./keys";
import { overlayRoot } from "./overlays";
import { place, type Align, type Side } from "./place";

/** GPUI's defaults: half a second to show, and a grace period to move between tips without waiting again. */
const DELAY = 500;
const GRACE = 300;

// A tip that waits longer than the one just hidden still waits.
let lastHidden = { at: -Infinity, delay: 0 };
// One tip at a time: showing one hides the one before.
let hideShowing: (() => void) | null = null;

interface Props {
  content: ReactNode;
  /** A binding to show beside it, such as `secondary-b`. */
  keys?: string;
  side?: Side;
  align?: Align;
  /** What in the element a tip to its side lines its top up with (a selector), rather than the whole of it. */
  alignTo?: string;
  /** Shown no more, as while the menu it describes is open. */
  disabled?: boolean;
  /** How long the pointer rests before it shows, in ms. */
  delay?: number;
  /** Styles the tip itself, for one holding more than a line. */
  className?: string;
  /** One element, which gets the pointer handlers. */
  children: ReactElement<{
    onPointerEnter?: (event: SyntheticEvent) => void;
    onPointerLeave?: (event: SyntheticEvent) => void;
    onPointerDown?: (event: SyntheticEvent) => void;
  }>;
}

export function Tooltip({ content, keys, side = "below", align = "center", alignTo, disabled, delay = DELAY, className, children }: Props) {
  const [anchor, setAnchor] = useState<Element | null>(null);
  const timer = useRef(0);

  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor((shown) => {
      if (shown) lastHidden = { at: performance.now(), delay };
      return null;
    });
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (disabled) hide();
  }, [disabled]);

  const show = (target: Element) => {
    if (disabled) return;
    window.clearTimeout(timer.current);
    const now = () => {
      hideShowing?.();
      hideShowing = hide;
      setAnchor(target);
    };
    if (performance.now() - lastHidden.at < GRACE && lastHidden.delay >= delay) now();
    else timer.current = window.setTimeout(now, delay);
  };

  const props = children.props;
  return (
    <>
      {cloneElement(children, {
        onPointerEnter: (event) => {
          props.onPointerEnter?.(event);
          show(event.currentTarget as Element);
        },
        onPointerLeave: (event) => {
          props.onPointerLeave?.(event);
          hide();
        },
        onPointerDown: (event) => {
          props.onPointerDown?.(event);
          hide();
        },
      })}
      {anchor && content && createPortal(<Tip anchor={anchor} side={side} align={align} alignTo={alignTo} content={content} keys={keys} className={className} />, overlayRoot())}
    </>
  );
}

function Tip({ anchor, side, align, alignTo, content, keys, className = "" }: { anchor: Element; side: Side; align: Align; alignTo?: string; content: ReactNode; keys?: string; className?: string }) {
  const tip = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; side: Side } | null>(null);
  useCover(tip);
  useLayoutEffect(() => {
    const element = tip.current!;
    const fit = () => {
      const box = anchor.getBoundingClientRect();
      const top = (alignTo && anchor.querySelector(alignTo)?.getBoundingClientRect().top) || box.top;
      setPosition(place(new DOMRect(box.left, top, box.width, box.bottom - top), { width: element.offsetWidth, height: element.offsetHeight }, { side, align, gap: 6 }));
    };
    fit();
    // Again as it grows: what's in it may still be loading.
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [anchor, side, align, alignTo]);
  return (
    <div
      ref={tip}
      className={`tooltip ${className}`}
      role="tooltip"
      data-side={position?.side}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, opacity: position ? undefined : 0 }}
    >
      <span className="tooltip-text">{content}</span>
      {keys && <span className="tooltip-keys">{spell(keys)}</span>}
    </div>
  );
}
