import { cloneElement, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { useCover } from "./cover";
import { keys as spell } from "./keys";
import { overlayRoot } from "./overlays";
import { place, type Side } from "./place";

/** GPUI's defaults: half a second to show, and a grace period to move between tips without waiting again. */
const DELAY = 500;
const GRACE = 300;

let lastHidden = 0;
// One tip at a time: showing one hides the one before.
let hideShowing: (() => void) | null = null;

interface Props {
  content: ReactNode;
  /** A binding to show beside it, such as `secondary-b`. */
  keys?: string;
  side?: Side;
  /** Shown no more, as while the menu it describes is open. */
  disabled?: boolean;
  /** One element, which gets the pointer handlers. */
  children: ReactElement<{
    onPointerEnter?: (event: SyntheticEvent) => void;
    onPointerLeave?: (event: SyntheticEvent) => void;
    onPointerDown?: (event: SyntheticEvent) => void;
  }>;
}

export function Tooltip({ content, keys, side = "below", disabled, children }: Props) {
  const [anchor, setAnchor] = useState<Element | null>(null);
  const timer = useRef(0);

  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor((shown) => {
      if (shown) lastHidden = performance.now();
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
    if (performance.now() - lastHidden < GRACE) now();
    else timer.current = window.setTimeout(now, DELAY);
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
      {anchor && content && createPortal(<Tip anchor={anchor} side={side} content={content} keys={keys} />, overlayRoot())}
    </>
  );
}

function Tip({ anchor, side, content, keys }: { anchor: Element; side: Side; content: ReactNode; keys?: string }) {
  const tip = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; side: Side } | null>(null);
  useCover(tip);
  useLayoutEffect(() => {
    const element = tip.current!;
    setPosition(place(anchor.getBoundingClientRect(), { width: element.offsetWidth, height: element.offsetHeight }, { side, align: "center", gap: 6 }));
  }, [anchor, side]);
  return (
    <div
      ref={tip}
      className="tooltip"
      role="tooltip"
      data-side={position?.side}
      style={{ left: position?.left ?? 0, top: position?.top ?? 0, opacity: position ? undefined : 0 }}
    >
      <span className="tooltip-text">{content}</span>
      {keys && <span className="tooltip-keys">{spell(keys)}</span>}
    </div>
  );
}
