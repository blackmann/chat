// The empty thread's illustration (retro_mac.rs): a line drawing of a compact
// Mac (128K / Plus proportions) with keyboard and mouse, matrix rain on its
// screen, turning away from the pointer while it's over the drawing. While
// the first prompt is typed, the keys for what was typed dip and glow green,
// and each typed character drops down the next column in turn.
//
// A small wireframe renderer on a <canvas>: convex solids are projected, back
// faces culled, and painted far to near filled in the page colour, which hides
// the lines behind them. Edges are stroked where faces meet at an angle or on
// the silhouette; flat details are drawn while their face looks at the viewer.
import { useEffect, useRef } from "react";

const WIDTH = 380;
const HEIGHT = 330;
const CENTER: V3 = [0.15, 1.4, 0.7];
const DISTANCE = 11;
const CAMERA: V3 = [0, 0, DISTANCE];
const REST_YAW = 0.38;
const REST_PITCH = 0.3;
const MAX_YAW = 0.6;
const HIT_PAD = 10;
/** How often the rain moves on once the model has settled. */
const TICK = 66;
const DELETE = "\u0008";
const SHIFT = "\u000e";
const KEY_TRAVEL = 0.04;
const GLOW = 0.9;
const COLS = 18;
const ROWS = 15;
const GLYPHS = [..."ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:=*+-<>"];
const TAU = Math.PI * 2;

// ── Vectors ─────────────────────────────────────────────────────────────────

type V3 = [number, number, number];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (a: V3): V3 => {
  const len = Math.sqrt(dot(a, a));
  return len === 0 ? a : mul(a, 1 / len);
};
const lerp = (a: V3, b: V3, t: number) => add(a, mul(sub(b, a), t));
const centroid = (points: V3[]): V3 => mul(points.reduce(add, [0, 0, 0] as V3), 1 / Math.max(1, points.length));

// ── Model ───────────────────────────────────────────────────────────────────

interface Edge {
  a: number;
  b: number;
  faces: [number, number];
  /** Stroked whenever either face shows; otherwise only on the silhouette. */
  feature: boolean;
}
interface Decal {
  normal: V3;
  at: V3;
  lines: V3[][];
}
interface Screen {
  outline: V3[];
  rect: [number, number, number, number];
  radius: number;
  z: number;
}
interface Solid {
  verts: V3[];
  faces: number[][];
  normals: V3[];
  edges: Edge[];
  center: V3;
  decals: Decal[];
  screen?: Screen;
  sortable: boolean;
  key?: string;
}
interface Group {
  reference: V3;
  solids: Solid[];
}

/** A point on the glass; `u` runs left to right, `v` top to bottom. */
function screenAt(s: Screen, u: number, v: number): V3 {
  const [x0, y0, x1, y1] = s.rect;
  const m = 0.05;
  return [x0 + m + u * (x1 - x0 - 2 * m), y1 - m - v * (y1 - y0 - 2 * m), s.z];
}
function screenContains(s: Screen, p: V3, inset: number) {
  const [x0, y0, x1, y1] = s.rect;
  const r = s.radius;
  const [x, y] = p;
  if (x < x0 + inset || x > x1 - inset || y < y0 + inset || y > y1 - inset) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return Math.hypot(x - cx, y - cy) <= r - inset;
}

function solid(verts: V3[], faces: number[][]): Solid {
  const center = centroid(verts);
  const normals = faces.map((f) => {
    // Newell's method, then point it away from the centre.
    let n: V3 = [0, 0, 0];
    for (let i = 0; i < f.length; i++) {
      const a = verts[f[i]];
      const b = verts[f[(i + 1) % f.length]];
      n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
    }
    n = normalize(n);
    const mid = centroid(f.map((i) => verts[i]));
    return dot(n, sub(mid, center)) < 0 ? mul(n, -1) : n;
  });
  const shared = new Map<string, { a: number; b: number; fs: number[] }>();
  faces.forEach((f, fi) => {
    for (let k = 0; k < f.length; k++) {
      const a = f[k];
      const b = f[(k + 1) % f.length];
      const key = `${Math.min(a, b)},${Math.max(a, b)}`;
      let e = shared.get(key);
      if (!e) shared.set(key, (e = { a, b, fs: [] }));
      e.fs.push(fi);
    }
  });
  const crease = Math.cos((22 * Math.PI) / 180);
  const edges = [...shared.values()].map(({ a, b, fs }) => {
    const pair: [number, number] = [fs[0], fs[1] ?? fs[0]];
    return { a, b, faces: pair, feature: fs.length < 2 || dot(normals[pair[0]], normals[pair[1]]) < crease };
  });
  return { verts, faces, normals, edges, center, decals: [], sortable: false };
}

/** Join rings of equal length into a closed solid, capped at both ends. */
function loft(rings: V3[][]): Solid {
  const n = rings[0].length;
  const last = rings.length - 1;
  const faces = [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => last * n + i)];
  for (let r = 0; r < last; r++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      faces.push([r * n + i, r * n + j, (r + 1) * n + j, (r + 1) * n + i]);
    }
  return solid(rings.flat(), faces);
}

const atZ = (outline: [number, number][], z: number): V3[] => outline.map(([x, y]) => [x, y, z]);
const extrudeZ = (outline: [number, number][], from: number, to: number) => loft([atZ(outline, from), atZ(outline, to)]);
const prism = (bottom: V3[], top: V3[]) => loft([bottom, top]);

function roundRect([x0, y0, x1, y1]: [number, number, number, number], r: number, seg: number): [number, number][] {
  if (r <= 0)
    return [
      [x1, y1],
      [x0, y1],
      [x0, y0],
      [x1, y0],
    ];
  const corners: [number, number, number][] = [
    [x1 - r, y1 - r, 0],
    [x0 + r, y1 - r, 90],
    [x0 + r, y0 + r, 180],
    [x1 - r, y0 + r, 270],
  ];
  const points: [number, number][] = [];
  for (const [cx, cy, start] of corners)
    for (let i = 0; i <= seg; i++) {
      const a = ((start + (90 * i) / seg) * Math.PI) / 180;
      points.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  return points;
}

function outlineZ(rect: [number, number, number, number], r: number, z: number, seg: number): V3[] {
  const line = atZ(roundRect(rect, r, seg), z);
  line.push(line[0]);
  return line;
}

function bezier(p0: V3, p1: V3, p2: V3, p3: V3, steps: number): V3[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const u = 1 - t;
    return add(add(mul(p0, u * u * u), mul(p1, 3 * u * u * t)), add(mul(p2, 3 * u * t * t), mul(p3, t * t * t)));
  });
}

/** Units are 4 in. y is up, +z points at the viewer. */
function build(): { groups: Group[]; cables: V3[][] } {
  const groups: Group[] = [];
  // The computer.
  {
    const ZF = 1.25; // front of the bezel
    const ZS = 0.65; // seam between bezel and rear case
    const ZB = ZF - 2.725; // back
    const FOOT = 0.45; // height of the recessed chin
    const SEG = 4;
    const rear = loft([atZ(roundRect([-1.19, 0, 1.19, 3.39], 0.08, SEG), ZS), atZ(roundRect([-1.1, 0, 1.1, 3.27], 0.26, SEG), ZB)]);
    const topY = (z: number) => 3.39 + ((z - ZS) / (ZB - ZS)) * (3.27 - 3.39) + 0.002;
    const sideX = (z: number) => 1.19 + ((z - ZS) / (ZB - ZS)) * (1.1 - 1.19) + 0.002;
    // Carry-handle channel in the top, open at the back.
    const hz = -0.55;
    const back = ZB + 0.05;
    const channel = (w: number, front: number): V3[] => [
      [-w, topY(back), back],
      [-w, topY(front), front],
      [w, topY(front), front],
      [w, topY(back), back],
    ];
    rear.decals.push({ normal: [0, 1, -0.04], at: [0, topY(-0.4), -0.4], lines: [channel(0.5, hz), channel(0.42, hz + 0.08)] });
    // Vents low on each side, towards the back.
    for (const sign of [1, -1]) {
      const za = -1.25;
      const zb = -0.45;
      const lines = Array.from({ length: 8 }, (_, i): V3[] => {
        const y = 0.52 + i * 0.055;
        return [
          [sign * sideX(za), y, za],
          [sign * sideX(zb), y, zb],
        ];
      });
      rear.decals.push({ normal: [sign, 0, 0.04], at: [sign * sideX(-0.8), 0.7, -0.8], lines });
    }
    // Recessed chin: brightness symbol on the left, keyboard port on the right.
    const zc = ZF - 0.1;
    const chin = extrudeZ(roundRect([-1.16, 0, 1.16, FOOT], 0, SEG), ZS, zc);
    const sun = Array.from({ length: 17 }, (_, i): V3 => {
      const a = (i / 16) * TAU;
      return [-0.8 + Math.cos(a) * 0.035, 0.24 + Math.sin(a) * 0.035, zc];
    });
    chin.decals.push({ normal: [0, 0, 1], at: [0, 0.2, zc], lines: [sun, outlineZ([0.78, 0.13, 0.94, 0.33], 0, zc, 0), outlineZ([0.82, 0.18, 0.9, 0.28], 0, zc, 0)] });
    // Front bezel, its front edge chamfered on the top and sides.
    const ch = 0.06;
    const body = roundRect([-1.2, FOOT, 1.2, 3.4], 0.08, SEG);
    const bezel = loft([atZ(body, ZS), atZ(body, ZF - ch), atZ(roundRect([-1.2 + ch, FOOT, 1.2 - ch, 3.4 - ch], 0.05, SEG), ZF)]);
    // A wide opening whose walls slope back to the tube's frame.
    const zi = ZF - 0.16;
    const opening: [number, number, number, number] = [-0.98, 1.36, 0.98, 2.96];
    const frame: [number, number, number, number] = [-0.9, 1.46, 0.9, 2.91];
    const glass: [number, number, number, number] = [-0.83, 1.52, 0.83, 2.86];
    const glassR = 0.14;
    const corners = ([x0, y0, x1, y1]: [number, number, number, number], z: number): V3[] => [
      [x1, y1, z],
      [x0, y1, z],
      [x0, y0, z],
      [x1, y0, z],
    ];
    const oc = corners(opening, ZF);
    const fc = corners(frame, zi);
    const lines: V3[][] = [outlineZ(opening, 0.02, ZF, 2), outlineZ(frame, 0.03, zi, 2), outlineZ(glass, glassR, zi, 5)];
    for (let i = 0; i < 4; i++) lines.push([oc[i], fc[i]]);
    lines.push(
      outlineZ([-0.05, 0.9, 0.6, 0.95], 0, ZF, 0), // floppy slot
      outlineZ([0.58, 0.85, 0.9, 1.0], 0, ZF, 0), // eject housing
      outlineZ([0.66, 0.89, 0.84, 0.94], 0, ZF, 0),
      outlineZ([-0.97, 0.63, -0.83, 0.77], 0.025, ZF, 2), // badge
    );
    bezel.decals.push({ normal: [0, 0, 1], at: [0, 1.5, ZF], lines });
    const z = zi + 0.004;
    bezel.screen = { outline: atZ(roundRect(glass, glassR, 5), z), rect: glass, radius: glassR, z };
    groups.push({ reference: [0, 1.7, -0.1], solids: [rear, chin, bezel] });
  }
  // The keyboard, with its keys standing on the sloped top.
  {
    const [x0, x1, z0, z1, hb, hf] = [-1.72, 1.52, 1.72, 2.76, 0.2, 0.09];
    const h = (z: number) => hb + ((z - z0) / (z1 - z0)) * (hf - hb);
    const solids: Solid[] = [
      prism(
        [
          [x0, 0, z0],
          [x1, 0, z0],
          [x1, 0, z1],
          [x0, 0, z1],
        ],
        [
          [x0, hb, z0],
          [x1, hb, z0],
          [x1, hf, z1],
          [x0, hf, z1],
        ],
      ),
    ];
    const margin = 0.09;
    const gapBlock = 0.1;
    const u = (x1 - x0 - 2 * margin - gapBlock) / 19;
    const main = [
      [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2],
      [1.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5],
      [1.75, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.25],
      [2.25, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2.75],
      [1.25, 1.25, 1.25, 6.25, 1.25, 1.25, 1.25, 1.25],
    ];
    // Which character each main-block key stands for; '\0' keys never light.
    const typedBy = ["`1234567890-=\u0008", "\tqwertyuiop[]\\", "\0asdfghjkl;'\n", "\u000ezxcvbnm,./\0", "\0\0\0 \0\0\0\0"];
    const pad = [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [2, 1, 1]];
    const [g, inset, kh] = [0.016, 0.016, 0.05];
    const key = (a: number, b: number, c: number, d: number, label?: string) => {
      [a, b, c, d] = [a + g, b - g, c + g, d - g];
      const s = prism(
        [
          [a, h(c), c],
          [b, h(c), c],
          [b, h(d), d],
          [a, h(d), d],
        ],
        [
          [a + inset, h(c) + kh, c + inset],
          [b - inset, h(c) + kh, c + inset],
          [b - inset, h(d) + kh, d - inset],
          [a + inset, h(d) + kh, d - inset],
        ],
      );
      s.sortable = true;
      s.key = label;
      solids.push(s);
    };
    for (const [rows, start, isMain] of [
      [main, x0 + margin, true],
      [pad, x0 + margin + 15 * u + gapBlock, false],
    ] as const) {
      rows.forEach((row, r) => {
        const zc = z0 + 0.12 + r * u;
        let x = start;
        const labels = [...typedBy[r]];
        row.forEach((w, n) => {
          const label = isMain ? labels[n] : undefined;
          key(x, x + w * u, zc, zc + u, label && label !== "\0" ? label : undefined);
          x += w * u;
        });
      });
    }
    groups.push({ reference: [-0.1, 0.1, 2.24], solids });
  }
  // The mouse, its button at the far end.
  {
    const [a, b, c, d, i, hb, hf] = [1.78, 2.18, 2.05, 2.68, 0.04, 0.13, 0.1];
    const mouse = prism(
      [
        [a, 0, c],
        [b, 0, c],
        [b, 0, d],
        [a, 0, d],
      ],
      [
        [a + i, hb, c + i],
        [b - i, hb, c + i],
        [b - i, hf, d - i],
        [a + i, hf, d - i],
      ],
    );
    const y = (z: number) => hb + ((z - c - i) / (d - c - 2 * i)) * (hf - hb) + 0.001;
    const [b0, b1] = [c + 0.08, c + 0.26];
    mouse.decals.push({
      normal: [0, 1, 0.1],
      at: [(a + b) / 2, hb, c + 0.2],
      lines: [
        [
          [a + 0.08, y(b0), b0],
          [b - 0.08, y(b0), b0],
          [b - 0.08, y(b1), b1],
          [a + 0.08, y(b1), b1],
          [a + 0.08, y(b0), b0],
        ],
      ],
    });
    groups.push({ reference: [1.98, 0.05, 2.36], solids: [mouse] });
  }
  // Cables lie under everything and are painted first.
  const cables: V3[][] = [];
  {
    // Coiled keyboard cable out of the chin's port.
    const from: V3 = [0.86, 0.22, 1.15];
    const to: V3 = [0.95, 0.05, 1.6];
    const dir = normalize(sub(to, from));
    const side = normalize(cross(dir, [0, 1, 0]));
    const up = cross(side, dir);
    const [turns, steps] = [11, 154];
    cables.push(
      Array.from({ length: steps + 1 }, (_, k) => {
        const t = k / steps;
        const a = t * turns * TAU;
        return add(lerp(from, to, t), add(mul(side, Math.cos(a) * 0.045), mul(up, Math.sin(a) * 0.045)));
      }),
    );
    cables.push(bezier(to, [1.0, 0, 1.7], [0.9, 0.05, 1.7], [0.8, 0.1, 1.72], 24));
    cables.push(bezier([1.12, 0.3, -1.2], [2.0, 0, -1.0], [2.6, 0, 1.1], [1.98, 0.06, 2.05], 40));
  }
  return { groups, cables };
}

let model: ReturnType<typeof build> | null = null;
const MODEL = () => (model ??= build());

// ── Camera ──────────────────────────────────────────────────────────────────

class Camera {
  cy: number;
  sy: number;
  cp: number;
  sp: number;
  focal: number;
  ox: number;
  oy: number;
  constructor(yaw: number, pitch: number, w: number, h: number) {
    this.cy = Math.cos(yaw);
    this.sy = Math.sin(yaw);
    this.cp = Math.cos(pitch);
    this.sp = Math.sin(pitch);
    this.focal = Math.min(w * 1.75, h * 2.15);
    this.ox = w / 2;
    this.oy = h / 2;
  }
  turn(p: V3): V3 {
    const x = p[0] * this.cy + p[2] * this.sy;
    const z = -p[0] * this.sy + p[2] * this.cy;
    return [x, p[1] * this.cp - z * this.sp, p[1] * this.sp + z * this.cp];
  }
  view(p: V3): V3 {
    return this.turn(sub(p, CENTER));
  }
  project(v: V3): [number, number] {
    const d = DISTANCE - v[2];
    return [this.ox + (this.focal * v[0]) / d, this.oy - (this.focal * v[1]) / d];
  }
  point(p: V3) {
    return this.project(this.view(p));
  }
  facesViewer(normal: V3, at: V3) {
    return dot(this.turn(normal), sub(CAMERA, this.view(at))) > 0;
  }
}

// ── State ───────────────────────────────────────────────────────────────────

interface Rain {
  head: number;
  speed: number;
  len: number;
}

/** The key that types `c`, and whether Shift goes with it. */
export function keyFor(c: string): [string, boolean] {
  const SHIFTED = '~!@#$%^&*()_+{}|:"<>?';
  const BASE = "`1234567890-=[]\\;',./";
  if (/^[A-Z]$/.test(c)) return [c.toLowerCase(), true];
  const i = SHIFTED.indexOf(c);
  return i >= 0 ? [BASE[i], true] : [c, false];
}

/** How far down a key is and how brightly it glows, `t` seconds after a press. */
function keyPress(t: number): [number, number] {
  const down = t < 0.05 ? t / 0.05 : Math.max(0, 1 - (t - 0.05) / 0.15);
  const glow = t < 0.1 ? 1 : Math.max(0, 1 - (t - 0.1) / (GLOW - 0.1));
  return [down, glow * glow];
}

export class Art {
  yaw = REST_YAW;
  pitch = REST_PITCH;
  /** Where the pointer is over the drawing, -1..1 across and down. */
  pointer: [number, number] | null = null;
  last = performance.now();
  seed: number;
  rain: Rain[] = [];
  cells: number[] = [];
  swaps = 0;
  /** The typed character leading each column's current drop. */
  tips: (string | null)[] = Array(COLS).fill(null);
  column = 0;
  typed: string | null = null;
  presses: [string, number][] = [];

  constructor() {
    this.seed = (Date.now() ^ 0x9e3779b9) >>> 0 || 1;
    this.cells = Array.from({ length: COLS * ROWS }, () => this.glyph());
    this.rain = Array.from({ length: COLS }, () => this.drop(true));
  }
  random() {
    // xorshift32
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }
  glyph() {
    return Math.min(GLYPHS.length - 1, Math.floor(this.random() * GLYPHS.length));
  }
  drop(first: boolean): Rain {
    const head = first ? this.random() * ROWS * 1.6 - ROWS * 0.6 : -this.random() * 10;
    return { head, speed: 5 + this.random() * 9, len: 5 + Math.floor(this.random() * 12) };
  }
  /** Press the keys for whatever changed in the composer; the first text seen presses nothing. */
  observe(text: string) {
    const previous = this.typed;
    this.typed = text;
    if (previous === null || previous === text) return;
    const now = performance.now();
    const before = [...previous];
    const after = [...text];
    if (after.length <= before.length) {
      this.press(DELETE, now);
      return;
    }
    let common = 0;
    while (common < before.length && before[common] === after[common]) common++;
    const inserted = after.slice(common, common + after.length - before.length);
    for (const c of inserted.slice(-COLS)) this.dropTyped(c);
    for (const c of inserted.slice(-6).reverse()) {
      const [key, shifted] = keyFor(c);
      this.press(key, now);
      if (shifted) this.press(SHIFT, now);
    }
  }
  dropTyped(c: string) {
    const column = this.column;
    this.column = (column + 1) % COLS;
    this.rain[column] = { ...this.drop(false), head: 0 };
    this.tips[column] = /\s/.test(c) ? null : c;
  }
  press(key: string, at: number) {
    this.presses = this.presses.filter(([k]) => k !== key);
    this.presses.push([key, at]);
  }
  /** Move time on; true while something is still moving. */
  advance(now = performance.now()) {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const [yaw, pitch] = this.pointer ? [-this.pointer[0] * MAX_YAW, REST_PITCH + this.pointer[1] * 0.1] : [REST_YAW, REST_PITCH];
    const k = 1 - Math.exp(-dt * 6);
    this.yaw += (yaw - this.yaw) * k;
    this.pitch += (pitch - this.pitch) * k;
    const turning = Math.abs(yaw - this.yaw) > 0.0005 || Math.abs(pitch - this.pitch) > 0.0005;
    if (!turning) [this.yaw, this.pitch] = [yaw, pitch];
    for (let i = 0; i < COLS; i++) {
      this.rain[i].head += this.rain[i].speed * dt;
      if (this.rain[i].head - this.rain[i].len > ROWS) {
        this.rain[i] = this.drop(false);
        this.tips[i] = null;
      }
    }
    this.swaps += COLS * ROWS * 0.6 * dt;
    while (this.swaps >= 1) {
      this.swaps -= 1;
      this.cells[Math.min(this.cells.length - 1, Math.floor(this.random() * this.cells.length))] = this.glyph();
    }
    this.presses = this.presses.filter(([, at]) => (now - at) / 1000 < GLOW);
    return turning || this.presses.length > 0;
  }
}

// ── Painting ────────────────────────────────────────────────────────────────

interface Colors {
  line: string;
  background: string;
  green: string;
  dark: boolean;
  mono: string;
}

function strokeLines(ctx: CanvasRenderingContext2D, lines: [number, number][][], color: string) {
  ctx.beginPath();
  for (const line of lines) {
    if (line.length < 2) continue;
    ctx.moveTo(line[0][0], line[0][1]);
    for (const p of line.slice(1)) ctx.lineTo(p[0], p[1]);
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function withAlpha(color: string, a: number) {
  const m = /rgba?\(([^)]+)\)/.exec(color);
  if (!m) return color;
  const [r, g, b] = m[1].split(/[ ,/]+/).map(Number);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

function paint(ctx: CanvasRenderingContext2D, art: Art, w: number, h: number, colors: Colors) {
  const camera = new Camera(art.yaw, art.pitch, w, h);
  const now = performance.now();
  const presses = art.presses.map(([k, at]) => [k, (now - at) / 1000] as const);
  const { groups, cables } = MODEL();
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = "round";
  strokeLines(
    ctx,
    cables.map((l) => l.map((p) => camera.point(p))),
    colors.line,
  );
  const sorted = [...groups].sort((a, b) => camera.view(a.reference)[2] - camera.view(b.reference)[2]);
  for (const group of sorted) {
    const keys = group.solids.filter((s) => s.sortable).sort((a, b) => camera.view(a.center)[2] - camera.view(b.center)[2]);
    for (const s of [...group.solids.filter((s) => !s.sortable), ...keys]) paintSolid(ctx, s, camera, art, presses, colors);
  }
}

function paintSolid(ctx: CanvasRenderingContext2D, s: Solid, camera: Camera, art: Art, presses: (readonly [string, number])[], colors: Colors) {
  const pressed = s.key ? presses.find(([k]) => k === s.key) : undefined;
  const [down, glow] = pressed ? keyPress(pressed[1]) : [0, 0];
  const dip: V3 = [0, -down * KEY_TRAVEL, 0];
  const viewed = s.verts.map((v) => camera.view(add(v, dip)));
  const points = viewed.map((v) => camera.project(v));
  const shown = s.faces.map((f, i) => dot(camera.turn(s.normals[i]), sub(CAMERA, viewed[f[0]])) > 0);
  // Faces in the page colour hide whatever was drawn behind them.
  ctx.beginPath();
  s.faces.forEach((f, i) => {
    if (!shown[i]) return;
    ctx.moveTo(points[f[0]][0], points[f[0]][1]);
    for (const j of f.slice(1)) ctx.lineTo(points[j][0], points[j][1]);
    ctx.closePath();
  });
  ctx.fillStyle = colors.background;
  ctx.fill();
  // A lit key's top (the second face of a prism) fills green.
  if (glow > 0 && shown[1]) {
    const f = s.faces[1];
    ctx.beginPath();
    ctx.moveTo(points[f[0]][0], points[f[0]][1]);
    for (const j of f.slice(1)) ctx.lineTo(points[j][0], points[j][1]);
    ctx.closePath();
    ctx.fillStyle = withAlpha(colors.green, 0.55 * glow);
    ctx.fill();
  }
  if (s.screen) paintScreen(ctx, s.screen, camera, art, colors);
  const edges = s.edges
    .filter((e) => {
      const a = shown[e.faces[0]];
      const b = shown[e.faces[1]];
      return (a || b) && (e.feature || a !== b);
    })
    .map((e) => [points[e.a], points[e.b]]);
  strokeLines(ctx, edges, colors.line);
  if (glow > 0) strokeLines(ctx, edges, withAlpha(colors.green, glow));
  for (const d of s.decals)
    if (camera.facesViewer(d.normal, d.at))
      strokeLines(
        ctx,
        d.lines.map((l) => l.map((p) => camera.point(p))),
        colors.line,
      );
}

function paintScreen(ctx: CanvasRenderingContext2D, screen: Screen, camera: Camera, art: Art, colors: Colors) {
  if (!camera.facesViewer([0, 0, 1], screenAt(screen, 0.5, 0.5))) return;
  // Light rain on black glass in the dark theme, ink on pale glass in the light one.
  const [glass, trail, head] = colors.dark ? ["#08090a", [200, 205, 215], "#ffffff"] : ["#ececea", [70, 72, 78], "#0a0a0c"];
  const outline = screen.outline.map((p) => camera.point(p));
  ctx.beginPath();
  ctx.moveTo(outline[0][0], outline[0][1]);
  for (const p of outline.slice(1)) ctx.lineTo(p[0], p[1]);
  ctx.closePath();
  ctx.fillStyle = glass as string;
  ctx.fill();
  // One glyph per lit cell, sized to the projected row height.
  const a = camera.point(screenAt(screen, 0.5, 0.5));
  const b = camera.point(screenAt(screen, 0.5, 0.5 + 1 / ROWS));
  const row = Math.hypot(b[1] - a[1], b[0] - a[0]);
  const size = Math.round(row * 1.05 * 4) / 4;
  if (size < 3) return;
  ctx.font = `${size}px ${colors.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const [tr, tg, tb] = trail as number[];
  art.rain.forEach((rain, c) => {
    for (let r = 0; r < ROWS; r++) {
      const dist = rain.head - r;
      if (dist < 0 || dist > rain.len) continue;
      const at = screenAt(screen, (c + 0.5) / COLS, (r + 0.5) / ROWS);
      if (!screenContains(screen, at, 0.03)) continue;
      const fade = 1 - dist / rain.len;
      const tip = dist < 1 ? art.tips[c] : null;
      ctx.fillStyle = tip ? colors.green : dist < 1 ? (head as string) : `rgba(${tr}, ${tg}, ${tb}, ${fade * fade * 0.9})`;
      const [x, y] = camera.point(at);
      ctx.fillText(tip ?? GLYPHS[art.cells[c * ROWS + r]], x, y);
    }
  });
}

/** The drawing's extent at rest, padded: the pointer counts over it. */
function restBounds(w: number, h: number) {
  const camera = new Camera(REST_YAW, REST_PITCH, w, h);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of MODEL().groups)
    for (const s of g.solids)
      for (const v of s.verts) {
        const [x, y] = camera.point(v);
        [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
      }
  return { left: x0 - HIT_PAD, top: y0 - HIT_PAD, right: x1 + HIT_PAD, bottom: y1 + HIT_PAD };
}

function readColors(probe: HTMLElement): Colors {
  const style = getComputedStyle(probe);
  const background = style.backgroundColor;
  const [r, g, b] = (/\d+(\.\d+)?/g.exec(background) ? background.match(/\d+(\.\d+)?/g)!.map(Number) : [255, 255, 255]) as number[];
  return {
    line: style.color,
    background,
    green: style.borderTopColor,
    dark: 0.299 * r + 0.587 * g + 0.114 * b < 128,
    mono: style.fontFamily,
  };
}

/** `typed` is the composer's text: what changes in it is pressed on the keyboard. */
export function RetroMac({ typed }: { typed: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const art = useRef<Art | null>(null);
  art.current ??= new Art();
  art.current.observe(typed);
  const wake = useRef<() => void>(() => {});
  useEffect(() => wake.current(), [typed]);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const state = art.current!;
    let colors = readColors(el);
    let frame = 0;
    let timer = 0;
    let visible = true;
    let stopped = false;
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const recolor = () => (colors = readColors(el));
    scheme.addEventListener("change", recolor);
    const theme = new MutationObserver(recolor);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });

    const draw = () => {
      frame = 0;
      timer = 0;
      if (stopped) return;
      const { width, height } = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
        el.width = Math.round(width * dpr);
        el.height = Math.round(height * dpr);
      }
      const turning = state.advance();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paint(ctx, state, width, height, colors);
      schedule(turning);
    };
    // Smoothly while turning; the rain on its tick; nothing while out of sight or in the background.
    const schedule = (turning: boolean) => {
      if (stopped || frame || timer) return;
      if (!visible || document.hidden || !document.hasFocus()) return;
      if (turning) frame = requestAnimationFrame(draw);
      else timer = window.setTimeout(draw, TICK);
    };
    const resume = () => {
      if (!frame && !timer) {
        state.last = performance.now();
        schedule(true);
      }
    };
    wake.current = resume;
    const onMove = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      const hit = restBounds(rect.width, rect.height);
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const inside = x >= hit.left && x <= hit.right && y >= hit.top && y <= hit.bottom;
      const pointer: [number, number] | null = inside ? [((x - hit.left) / (hit.right - hit.left)) * 2 - 1, ((y - hit.top) / (hit.bottom - hit.top)) * 2 - 1] : null;
      if (pointer || state.pointer) {
        state.pointer = pointer;
        resume();
      }
    };
    const onLeave = () => {
      state.pointer = null;
      resume();
    };
    const seen = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) resume();
    });
    seen.observe(el);
    window.addEventListener("mousemove", onMove);
    document.addEventListener("mouseleave", onLeave);
    window.addEventListener("focus", resume);
    window.addEventListener("blur", onLeave);
    document.addEventListener("visibilitychange", resume);
    draw();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      seen.disconnect();
      theme.disconnect();
      scheme.removeEventListener("change", recolor);
      window.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", onLeave);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  return <canvas ref={canvas} className="chat-retro-mac" style={{ width: WIDTH, height: HEIGHT }} aria-hidden />;
}
