import { AnimatePresence, useIsPresent } from "motion/react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bubble } from "./bubble";
import { useCover } from "./cover";
import { useEscape } from "./escape";
import { overlayRoot } from "./overlays";
import { anchorBox, place, type Align, type Anchor, type Side } from "./place";

export interface PopoverProps {
  open: boolean;
  /** What it opens beside: the trigger, a rectangle, or a point. */
  anchor: Anchor | null;
  /** Closed by clicking away, Escape, or the window losing focus. */
  onClose: () => void;
  side?: Side;
  align?: Align;
  gap?: number;
  /** Open as a drop from the trigger, as menus do; otherwise it fades in. */
  bubble?: boolean;
  className?: string;
  style?: CSSProperties;
  /**
   * Presses inside elements marked `data-owner` with this id aren't clicking
   * away: for a menu's submenus, drawn beside it.
   */
  owner?: string;
  children: ReactNode;
}

/** Something floating beside an anchor, in the overlay layer. */
export function Popover({ open, ...props }: PopoverProps) {
  return createPortal(<AnimatePresence>{open && props.anchor && <Panel {...props} anchor={props.anchor} />}</AnimatePresence>, overlayRoot());
}

function Panel({ anchor, onClose, side = "below", align = "start", gap, bubble, className = "", style, owner, children }: Omit<PopoverProps, "open"> & { anchor: Anchor }) {
  const panel = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const [position, setPosition] = useState<{ left: number; top: number; side: Side } | null>(null);
  const close = useEffectEvent(onClose);
  const anchored = useRef(anchor);
  anchored.current = anchor;

  // Placed once its size is known, before it's painted; again as it grows
  // or shrinks (a menu being searched), keeping to the side it chose.
  useLayoutEffect(() => {
    const element = panel.current!;
    const fit = () => {
      const next = place(anchorBox(anchor), { width: element.offsetWidth, height: element.offsetHeight }, { side, align, gap });
      setPosition((now) => (now && now.left === next.left && now.top === next.top && now.side === next.side ? now : next));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [anchor, side, align, gap]);

  useCover(panel, present);
  useEscape(() => close(), present);

  useEffect(() => {
    if (!present) return;
    const returnTo = document.activeElement as HTMLElement | null;
    const outside = (target: EventTarget | null) => {
      if (!(target instanceof Node)) return true;
      if (panel.current?.contains(target)) return false;
      // Pressing the trigger again is its own toggle.
      const trigger = anchored.current;
      if (trigger instanceof Element && trigger.contains(target)) return false;
      const element = target instanceof Element ? target : target.parentElement;
      return !(owner && element?.closest(`[data-owner="${owner}"]`));
    };
    const onPointerDown = (event: PointerEvent) => {
      if (outside(event.target)) close();
    };
    // A click on a page in the browser tab lands in another webview: this one just loses focus.
    const onBlur = () => close();
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", onBlur);
      // Focus goes back where it came from, unless it has since moved on.
      const active = document.activeElement;
      if (returnTo?.isConnected && (!active || active === document.body || panel.current?.contains(active))) returnTo.focus({ preventScroll: true });
    };
  }, [present, owner]);

  const box = anchorBox(anchor);
  const placed = position?.side ?? side;
  // The drop grows from the trigger's edge that faces the popover.
  const from =
    box.width === 0 && box.height === 0
      ? { x: box.left, y: box.top }
      : placed === "above"
        ? { x: box.left + box.width / 2, y: box.top + 4 }
        : placed === "below"
          ? { x: box.left + box.width / 2, y: box.bottom - 4 }
          : { x: placed === "right" ? box.right - 4 : box.left + 4, y: box.top + box.height / 2 };

  // Until it's placed it's only measured: see-through rather than hidden, as
  // what's inside may take focus as it mounts, and hidden things refuse it.
  return (
    <div
      ref={panel}
      className={`popover ${bubble ? "" : "popover-plain"} ${className}`}
      data-side={placed}
      data-owner={owner}
      // Menus in the title bar shouldn't move the window.
      data-tauri-drag-region="false"
      style={{ ...style, left: position?.left ?? 0, top: position?.top ?? 0, opacity: position ? undefined : 0, pointerEvents: present ? undefined : "none" }}
    >
      {bubble ? <Bubble from={from}>{children}</Bubble> : children}
    </div>
  );
}
