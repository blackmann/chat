// Runs the panels' folds and writes the layout to the app's root as CSS
// variables each frame, so a fold animates without React drawing anything.
// The chrome reads the variables (app.css); a few things that switch rather
// than slide (the brand, the resize handles) read data attributes.
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { easeOutQuart, FOLD_CLOSE_MS, FOLD_OPEN_MS, layout, controls, variables } from "./layout";

/** A value easing towards 0 or 1 over the fold's time. */
class Fold {
  value: number;
  private from = 0;
  private to: number;
  private start = 0;
  private ms = 0;
  constructor(open: boolean) {
    this.value = this.to = open ? 1 : 0;
  }
  set(open: boolean, now: number) {
    const to = open ? 1 : 0;
    if (to === this.to) return;
    this.from = this.value;
    this.to = to;
    this.start = now;
    this.ms = open ? FOLD_OPEN_MS : FOLD_CLOSE_MS;
  }
  /** Step to `now`; says whether it's still moving. */
  step(now: number): boolean {
    if (this.value === this.to) return false;
    const t = Math.min(1, (now - this.start) / this.ms);
    this.value = this.from + (this.to - this.from) * easeOutQuart(t);
    if (t >= 1) this.value = this.to;
    return this.value !== this.to;
  }
}

export interface LayoutInputs {
  threadsOpen: boolean;
  sideOpen: boolean;
  widths: [number, number];
  /** The chat shows: it keeps its column still as panels fold. */
  chat: boolean;
  /** More than the chat's tab is open: the title turns into tabs. */
  tabbed: boolean;
  /** The dashboard's sheet spans the window whatever the panels. */
  dashboard: boolean;
}

export function useLayout(root: RefObject<HTMLElement | null>, inputs: LayoutInputs) {
  const folds = useRef<{ left: Fold; right: Fold; tabs: Fold } | null>(null);
  folds.current ??= { left: new Fold(inputs.threadsOpen), right: new Fold(inputs.sideOpen), tabs: new Fold(inputs.tabbed) };
  const latest = useRef(inputs);
  latest.current = inputs;
  const frame = useRef(0);

  const paint = () => {
    const element = root.current;
    const f = folds.current!;
    if (!element) return;
    const i = latest.current;
    const l = layout(window.innerWidth, i.widths, [f.left.value, f.right.value], i.chat, f.tabs.value);
    const vars = variables(l);
    for (const [name, value] of Object.entries(vars)) element.style.setProperty(name, value);
    element.dataset.leftSettled = String(f.left.value === 1);
    element.dataset.rightSettled = String(f.right.value === 1);
    element.dataset.leftShown = String(f.left.value > 0);
    element.dataset.rightShown = String(f.right.value > 0);
    // "✦ Chat" needs room beside the window's buttons.
    element.dataset.brand = String(controls(l)[0] >= 166 || i.dashboard);
  };

  const tick = () => {
    frame.current = 0;
    const f = folds.current!;
    const now = performance.now();
    const moving = [f.left.step(now), f.right.step(now), f.tabs.step(now)].some(Boolean);
    paint();
    if (moving) frame.current = requestAnimationFrame(tick);
  };

  const kick = () => {
    if (!frame.current) frame.current = requestAnimationFrame(tick);
    // A window in the background gets no frames: land where the fold ends anyway.
    window.clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      tick();
    }, FOLD_OPEN_MS + 50);
  };
  const settle = useRef(0);

  useLayoutEffect(() => {
    const f = folds.current!;
    const now = performance.now();
    f.left.set(inputs.threadsOpen, now);
    f.right.set(inputs.sideOpen, now);
    f.tabs.set(inputs.tabbed, now);
    // Painted now too, so a change of widths or tab shows in this frame.
    paint();
    kick();
  });

  useEffect(() => {
    const resize = () => paint();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      cancelAnimationFrame(frame.current);
    };
  }, []);
}
