/*
 * Where a floating thing goes beside what opened it: on the chosen side and
 * corner, flipped to the other side when it wouldn't fit there, then kept
 * inside the window.
 */

export const MARGIN = 8;
/** The gap between a trigger and what it opens. */
export const GAP = 4;

export type Side = "below" | "above" | "right" | "left";
export type Align = "start" | "end" | "center";

export interface Placement {
  side?: Side;
  align?: Align;
  gap?: number;
}

export interface Placed {
  left: number;
  top: number;
  side: Side;
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

export function place(anchor: Box, size: { width: number; height: number }, { side = "below", align = "start", gap = GAP }: Placement = {}): Placed {
  const view = { width: window.innerWidth, height: window.innerHeight };
  const vertical = side === "below" || side === "above";

  const fits = (s: Side) =>
    s === "below"
      ? anchor.bottom + gap + size.height <= view.height - MARGIN
      : s === "above"
        ? anchor.top - gap - size.height >= MARGIN
        : s === "right"
          ? anchor.right + gap + size.width <= view.width - MARGIN
          : anchor.left - gap - size.width >= MARGIN;
  const opposite: Record<Side, Side> = { below: "above", above: "below", right: "left", left: "right" };
  // Flipped only when the other side has the room this one lacks.
  const chosen = fits(side) || !fits(opposite[side]) ? side : opposite[side];

  let left: number;
  let top: number;
  if (vertical) {
    top = chosen === "below" ? anchor.bottom + gap : anchor.top - gap - size.height;
    left = align === "start" ? anchor.left : align === "end" ? anchor.right - size.width : anchor.left + (anchor.width - size.width) / 2;
  } else {
    left = chosen === "right" ? anchor.right + gap : anchor.left - gap - size.width;
    top = align === "start" ? anchor.top : align === "end" ? anchor.bottom - size.height : anchor.top + (anchor.height - size.height) / 2;
  }
  return {
    left: clamp(left, MARGIN, view.width - MARGIN - size.width),
    top: clamp(top, MARGIN, view.height - MARGIN - size.height),
    side: chosen,
  };
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max));
}

/** An anchor: an element, a rectangle, or a point (a right-click's). */
export type Anchor = Element | DOMRect | { x: number; y: number };

export function anchorBox(anchor: Anchor): Box {
  if (anchor instanceof Element) return anchor.getBoundingClientRect();
  if ("width" in anchor) return anchor;
  return { left: anchor.x, top: anchor.y, right: anchor.x, bottom: anchor.y, width: 0, height: 0 };
}
