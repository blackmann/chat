import { usePresence } from "motion/react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { refreshCovers } from "./cover";

/*
 * Popovers that open like a drop of liquid, as bubble.rs drew them: a bright
 * droplet pinches out of the trigger, swells into an egg (height leads
 * width), overshoots a touch and settles into the menu, whose contents are
 * revealed through it. Closing runs back into the trigger, shape only.
 *
 * Everything is a function of the time since opening, written straight to
 * the elements' styles each frame, so React doesn't render per frame.
 */

interface Spring {
  stiffness: number;
  /** Ratio to critical: 1 settles without overshoot, less bounces. */
  damping: number;
}

/** Height's spring: quick, with a little bounce. */
const HEIGHT: Spring = { stiffness: 520, damping: 0.72 };
/** Width's spring: slower and a beat later, so the drop is an egg first. */
const WIDTH: Spring = { stiffness: 340, damping: 0.72 };
const WIDTH_LAG = 0.035;
/** The drop's centre glides from the trigger to the menu's without overshoot. */
const TRAVEL: Spring = { stiffness: 572, damping: 1 };
const CLOSE: Spring = { stiffness: 700, damping: 1 };
/** Past these the springs are within a hair of rest. */
const OPEN_FOR = 0.6;
const CLOSE_FOR = 0.22;
const DROP = 18;
export const RADIUS = 10;

/** Progress from 0 to 1 (and past it, when bouncing) `t` seconds in. */
function at({ stiffness, damping: z }: Spring, t: number) {
  if (t <= 0) return 0;
  const w = Math.sqrt(stiffness);
  if (z >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - z * z);
  return 1 - Math.exp(-z * w * t) * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t));
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

type Point = { x: number; y: number };
type Rect = { left: number; top: number; width: number; height: number };

/** The drop between `from` and the menu `to`, with height, width and travel progress. */
function shape(from: Point, to: Rect, h: number, w: number, c: number) {
  const width = Math.max(2, lerp(DROP, to.width, w));
  const height = Math.max(2, lerp(DROP * 1.15, to.height, h));
  const x = lerp(from.x, to.left + to.width / 2, c);
  const y = lerp(from.y, to.top + to.height / 2, c);
  // A pill while it's a drop, tightening to the menu's corners as it settles.
  const settle = smooth(0.55, 1, Math.min(h, w));
  const radius = lerp(Math.min(width, height) / 2, RADIUS, settle);
  return { left: x - width / 2, top: y - height / 2, width, height, radius, settle };
}

/** Lay the drop over `to`'s box, relative to it, lit and shadowed for how far it's got. */
function paint(drop: HTMLElement, box: Rect, s: ReturnType<typeof shape>, fade: number) {
  const lift = Math.max(s.settle, 0.3);
  const style = drop.style;
  style.left = `${s.left - box.left}px`;
  style.top = `${s.top - box.top}px`;
  style.width = `${s.width}px`;
  style.height = `${s.height}px`;
  style.borderRadius = `${s.radius}px`;
  style.opacity = `${fade}`;
  style.boxShadow =
    `0 ${2 + 8 * lift}px ${6 + 14 * lift}px -3px rgb(0 0 0 / ${0.04 + 0.08 * lift}), ` +
    `0 ${2 + 2 * lift}px ${4 + 2 * lift}px -2px rgb(0 0 0 / 0.08)`;
  // The surface is brightened while it's liquid; see .bubble-drop::before.
  style.setProperty("--sheen", `${1 - s.settle}`);
}

function reduced() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

interface Props {
  /** The point on the trigger the drop grows from, in the window. */
  from: Point;
  children: ReactNode;
}

/** The open popover's surface: its child, revealed through a drop growing from `from`. */
export function Bubble({ from, children }: Props) {
  const [present, remove] = usePresence();
  const box = useRef<HTMLDivElement>(null);
  const drop = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // Where the menu settled, for the drop to close from.
  const settled = useRef<Rect | null>(null);
  const origin = useRef(from);
  origin.current = from;

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = (): Rect => {
      const r = element.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    };
    const rest = () => {
      const style = drop.current!.style;
      style.cssText = "";
      style.setProperty("--sheen", "0");
      content.current!.style.clipPath = "";
      content.current!.style.opacity = "";
    };
    let frame = 0;

    if (present) {
      if (reduced()) {
        rest();
        settled.current = measure();
        return;
      }
      const start = performance.now();
      const tick = () => {
        const t = (performance.now() - start) / 1000;
        const bounds = measure();
        settled.current = bounds;
        if (t >= OPEN_FOR) {
          rest();
          refreshCovers();
          return;
        }
        const h = at(HEIGHT, t);
        const w = at(WIDTH, t - WIDTH_LAG);
        const s = shape(origin.current, bounds, h, w, at(TRAVEL, t));
        paint(drop.current!, bounds, s, 1);
        // The contents show through the drop only, once it's most of the way there.
        const inset = [s.top - bounds.top, bounds.left + bounds.width - s.left - s.width, bounds.top + bounds.height - s.top - s.height, s.left - bounds.left];
        content.current!.style.clipPath = `inset(${inset.map((n) => `${n}px`).join(" ")} round ${s.radius}px)`;
        content.current!.style.opacity = `${smooth(0.45, 0.9, Math.min(h, w))}`;
        frame = requestAnimationFrame(tick);
      };
      tick();
      return () => cancelAnimationFrame(frame);
    }

    // Closing: the drop runs back into the trigger, the contents gone at once.
    const bounds = settled.current ?? measure();
    if (reduced()) {
      remove();
      return;
    }
    content.current!.style.opacity = "0";
    const start = performance.now();
    const tick = () => {
      const t = (performance.now() - start) / 1000;
      if (t >= CLOSE_FOR) return remove();
      const p = 1 - at(CLOSE, t);
      paint(drop.current!, measure(), shape(origin.current, bounds, p, p, p), smooth(0, 0.5, p));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [present]);

  return (
    <div ref={box} className="bubble" data-closing={present ? undefined : true}>
      <div ref={drop} className="bubble-drop" />
      <div ref={content} className="bubble-content">
        {children}
      </div>
    </div>
  );
}
