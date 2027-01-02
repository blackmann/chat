// What the games draw with: the theme's colours, a canvas that draws only
// while something moves, and a small wireframe kit. Solids are outlined and
// filled in the page colour, which hides the lines behind them.
import { useEffect, useRef, type RefObject } from "react";

export const TAU = Math.PI * 2;
export type Ctx = CanvasRenderingContext2D;
export type XY = [number, number];

const TOKENS = { page: "--background", text: "--text", muted: "--muted", quiet: "--quiet", line: "--border", shade: "--panel", green: "--green", blue: "--blue", red: "--red", amber: "--amber", purple: "--lane-1" } as const;
export type Colours = Record<keyof typeof TOKENS, string> & { mono: string; ui: string };

function readColours(near: HTMLElement): Colours {
  const probe = document.createElement("span");
  probe.style.display = "none";
  near.parentElement!.append(probe);
  const out = { mono: "monospace", ui: "sans-serif" } as Colours;
  for (const [name, token] of Object.entries(TOKENS)) {
    probe.style.color = `var(${token})`;
    out[name as keyof typeof TOKENS] = getComputedStyle(probe).color;
  }
  probe.style.fontFamily = "var(--mono-font)";
  out.mono = getComputedStyle(probe).fontFamily;
  probe.style.fontFamily = "var(--ui-font)";
  out.ui = getComputedStyle(probe).fontFamily;
  probe.remove();
  return out;
}

export interface Frame {
  g: Ctx;
  w: number;
  h: number;
  c: Colours;
  /** Seconds since the last frame, 0 on the first after a rest. */
  dt: number;
}

/**
 * Draws on the canvas until `draw` says nothing is moving, and again when the
 * returned function is called, or the theme or size changes. Out of sight or
 * in the background, it waits.
 */
export function useCanvas(canvas: RefObject<HTMLCanvasElement | null>, draw: (frame: Frame) => boolean): () => void {
  const latest = useRef(draw);
  latest.current = draw;
  const wake = useRef(() => {});
  useEffect(() => {
    const el = canvas.current!;
    const g = el.getContext("2d")!;
    let c = readColours(el);
    let frame = 0;
    let last = 0;
    let visible = true;
    const paint = (now: number) => {
      frame = 0;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      const dpr = window.devicePixelRatio || 1;
      const [pw, ph] = [Math.round(w * dpr), Math.round(h * dpr)];
      if (el.width !== pw || el.height !== ph) {
        el.width = pw;
        el.height = ph;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.lineWidth = 1.15;
      g.lineJoin = g.lineCap = "round";
      g.globalAlpha = 1;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
      last = now;
      if (latest.current({ g, w, h, c, dt })) ask();
      else last = 0;
    };
    const ask = () => {
      if (!frame && visible && !document.hidden) frame = requestAnimationFrame(paint);
    };
    wake.current = ask;
    const recolour = () => {
      c = readColours(el);
      ask();
    };
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", recolour);
    const theme = new MutationObserver(recolour);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    const size = new ResizeObserver(ask);
    size.observe(el);
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) ask();
      else last = 0;
    });
    seen.observe(el);
    document.addEventListener("visibilitychange", ask);
    ask();
    return () => {
      wake.current = () => {};
      cancelAnimationFrame(frame);
      theme.disconnect();
      size.disconnect();
      seen.disconnect();
      scheme.removeEventListener("change", recolour);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [canvas]);
  return useRef(() => wake.current()).current;
}

export function poly(g: Ctx, points: XY[]) {
  g.beginPath();
  points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
}

/** Looks down on a floor turned by `yaw`; higher up is up the page. */
export class Camera {
  readonly sin: number;
  readonly cos: number;
  /** How much of the floor's depth, and of height, shows. */
  readonly depth: number;
  readonly rise: number;
  constructor(
    readonly yaw: number,
    pitch: number,
    readonly x: number,
    readonly y: number,
    readonly scale: number,
  ) {
    this.sin = Math.sin(yaw);
    this.cos = Math.cos(yaw);
    this.depth = Math.sin(pitch);
    this.rise = Math.cos(pitch);
  }
  at(x: number, y: number, z = 0): XY {
    return [this.x + (x * this.cos - y * this.sin) * this.scale, this.y + ((x * this.sin + y * this.cos) * this.depth - z * this.rise) * this.scale];
  }
  /** The place on the floor under a point of the page. */
  floor(px: number, py: number): XY {
    const a = (px - this.x) / this.scale;
    const b = (py - this.y) / this.scale / this.depth;
    return [a * this.cos + b * this.sin, -a * this.sin + b * this.cos];
  }

  /** A turned solid standing at (x, y): its [radius, height]s from the foot up. */
  lathe(g: Ctx, profile: XY[], x: number, y: number, lift = 0, size = 1) {
    const ring = ([r, z]: XY): [number, number, number, number] => {
      const [X, Y] = this.at(x, y, z * size + lift);
      return [X, Y, r * size * this.scale, r * size * this.scale * this.depth];
    };
    let a = ring(profile[0]);
    g.beginPath();
    g.ellipse(...a, 0, 0, TAU);
    g.fill();
    g.stroke();
    for (const step of profile.slice(1)) {
      const b = ring(step);
      g.beginPath();
      g.ellipse(...a, 0, 0, Math.PI);
      g.lineTo(b[0] - b[2], b[1]);
      g.ellipse(...b, 0, Math.PI, TAU);
      g.closePath();
      g.fill();
      g.beginPath();
      g.moveTo(a[0] - a[2], a[1]);
      g.lineTo(b[0] - b[2], b[1]);
      g.moveTo(a[0] + a[2], a[1]);
      g.lineTo(b[0] + b[2], b[1]);
      g.stroke();
      g.beginPath();
      g.ellipse(...b, 0, 0, TAU);
      g.fill();
      g.globalAlpha = 0.55;
      g.stroke();
      g.globalAlpha = 1;
      a = b;
    }
  }

  /** A box from a corner: the front, the side in sight, and the top. */
  box(g: Ctx, x: number, y: number, z: number, w: number, d: number, h: number) {
    const c = (i: number, j: number, k: number) => this.at(x + i * w, y + j * d, z + k * h);
    const side = this.yaw > 0 ? 1 : 0;
    for (const face of [
      [c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)],
      [c(side, 0, 0), c(side, 1, 0), c(side, 1, 1), c(side, 0, 1)],
      [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
    ]) {
      poly(g, face);
      g.fill();
      g.stroke();
    }
  }
}

/** Moves `from` towards `to`, the same at any frame rate. */
export const ease = (from: number, to: number, dt: number, rate = 9) => (Math.abs(to - from) < 0.001 ? to : to + (from - to) * Math.exp(-dt * rate));
