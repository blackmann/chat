// The games' cartridges: slabs stacked side by side on a shelf, turned away
// with their spines showing. One that's pointed at comes round to show its
// face, its label's picture coming alive, and the others move over for it.
import { marble } from "./draw";
import { poly, TAU, type Colours, type Ctx, type Frame, type XY } from "./pen";
import type { GameId } from "./store";

/** A cartridge's height, connector and all, and its width seen from the front. */
export const CART_H = 290;
const FACE_W = 196;
const TURNED = 1.05;
const TILTED = 0.16;
const HALF = 18;
/** Its width turned away, how far apart they stand in the stack, and the room either side of one that's out. */
const SIDE_W = FACE_W * Math.cos(TURNED) + 2 * HALF * Math.sin(TURNED);
const STEP = 62;
const ROOM = 16;
/** Parted, they stand this much to the left, as each in the stack shows by its left edge. */
const LEAN = 18;
/** The widest the stack gets: the middle one out. */
export const SHELF_W = FACE_W + 2 * (ROOM + SIDE_W + LEAN);

/** The middle of each of `count` cartridges, from the shelf's own: stacked, or parted around the one that's out. */
export function shelve(count: number, out: number | null): number[] {
  const middles: number[] = [];
  let edge = 0;
  let width = 0;
  for (let i = 0; i < count; i++) {
    const wide = i === out ? FACE_W : SIDE_W;
    middles.push(edge + wide / 2);
    width = edge + wide;
    // The next overlaps this one, unless either is out.
    edge += i === out || i + 1 === out ? wide + ROOM : STEP;
  }
  // Set over a little to the side that's out, so the gaps fall in the same
  // places whichever it is: moving along, the next one opens under the pointer.
  const over = out === null ? 0 : ((out - (count - 1) / 2) * (SIDE_W - STEP - ROOM)) / 2 - LEAN;
  return middles.map((x) => x - width / 2 + over);
}

/**
 * The cartridge meant by a pointer `x` from the shelf's middle. The one that's
 * out stays so until the pointer is on another: as they part, none can slip
 * from under the pointer and back again.
 */
export function pointedAt(count: number, out: number | null, x: number): number | null {
  const middles = shelve(count, out);
  // Those to the right stand in front.
  for (let i = count - 1; i >= 0; i--) if (i !== out && Math.abs(x - middles[i]) <= SIDE_W / 2) return i;
  return out;
}

/** What of a cartridge can be pressed, as [left, width] from the shelf's middle. */
export const footprint = (count: number, out: number | null, i: number): [number, number] => {
  const wide = i === out ? FACE_W : SIDE_W;
  return [shelve(count, out)[i] - wide / 2, wide];
};

export interface Pose {
  x: number;
  yaw: number;
  pitch: number;
  lift: number;
  /** How alive the picture is, 0 to 1, and its clock. */
  awake: number;
  time: number;
}
export const atRest = (x: number): Pose => ({ x, yaw: TURNED, pitch: TILTED, lift: 0, awake: 0, time: 0 });

/** Where a pose is headed: round to face you, leaning a little to the pointer (-0.5 to 0.5 each way), or turned away. */
export const poseFor = (facing: boolean, x: number, y: number) =>
  facing ? { yaw: -x * 0.16, pitch: y * 0.1, lift: 1, awake: 1 } : { yaw: TURNED, pitch: TILTED, lift: 0, awake: 0 };

/** The label's pictures, in a box of 70 to each side and 52 up and down. */
const PICTURES: Record<GameId, (g: Ctx, c: Colours, t: number, awake: number) => void> = {
  chess(g, c, t, awake) {
    for (let i = -3; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const at = (x: number, y: number): XY => [x * 20 + (y - 1) * x * 4, 24 + y * 13];
        poly(g, [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
        g.strokeStyle = g.fillStyle = c.line;
        if ((i + j) & 1) {
          g.globalAlpha = 0.5;
          g.fill();
          g.globalAlpha = 1;
        }
        g.stroke();
      }
    g.save();
    g.translate(0, 38 - Math.abs(Math.sin(t * 3.2)) * 9 * awake);
    g.strokeStyle = c.text;
    g.fillStyle = c.page;
    for (const [w, y, h] of [[23, 0, 6], [18, -7, 5]]) {
      g.beginPath();
      g.ellipse(0, y, w, h, 0, 0, TAU);
      g.fill();
      g.stroke();
    }
    poly(g, [[-14, -9], [-13, -28], [-3, -43], [-21, -38], [-26, -47], [-11, -65], [-4, -78], [1, -70], [12, -62], [18, -42], [15, -9]]);
    g.fill();
    g.stroke();
    g.beginPath();
    g.arc(-7, -58, 1.5, 0, TAU);
    g.moveTo(1, -70);
    g.quadraticCurveTo(9, -46, 6, -12);
    g.stroke();
    g.restore();
  },
  typing(g, c, t, awake) {
    ["A", "S", "D"].forEach((ch, i) => {
      const on = awake * Math.max(0, Math.sin(t * 5 - i * 1.5)) ** 3;
      const [x, y, deep] = [-64 + i * 45, -14 + on * 9, 12 - on * 9];
      g.fillStyle = c.page;
      g.strokeStyle = on > 0.1 ? c.green : c.text;
      g.beginPath();
      g.rect(x, y, 38, 34 + deep);
      g.fill();
      g.stroke();
      g.beginPath();
      g.rect(x, y, 38, 34);
      g.globalAlpha = on * 0.35;
      g.fillStyle = c.green;
      g.fill();
      g.globalAlpha = 1;
      g.stroke();
      g.fillStyle = on > 0.1 ? c.green : c.text;
      g.font = `15px ${c.mono}`;
      g.fillText(ch, x + 19, y + 18);
    });
  },
  marbles(g, c, t, awake) {
    const hues = [c.green, c.blue, c.red, c.amber, c.purple];
    g.strokeStyle = c.line;
    for (const r of [0.82, 1.18]) {
      g.beginPath();
      g.ellipse(0, 4, 50 * r, 34 * r, 0, 0, TAU);
      g.stroke();
    }
    [0, 1, 2, 3, 1, 4, 2]
      .map((hue, i) => ({ hue, a: (i / 9) * TAU + t * 0.9 * awake }))
      .sort((p, q) => Math.sin(p.a) - Math.sin(q.a))
      .forEach(({ hue, a }) => marble(g, c.page, hues[hue], hue, Math.cos(a) * 50, 4 + Math.sin(a) * 34, 11.5, a * 3 + hue));
    g.strokeStyle = c.text;
    g.fillStyle = c.page;
    for (const [y, w, h] of [[6, 13, 9], [2, 8, 5.5]]) {
      g.beginPath();
      g.ellipse(0, y, w, h, 0, 0, TAU);
      g.fill();
      g.stroke();
    }
  },
};

/** Draws one with its middle at (`mx`, `my`). */
export function drawCartridge({ g, c }: Frame, game: GameId, name: string, paused: boolean, live: boolean, pose: Pose, mx: number, my: number, scale: number) {
  const [cy, sy, cp, sp] = [Math.cos(pose.yaw), Math.sin(pose.yaw), Math.cos(pose.pitch), Math.sin(pose.pitch)];
  const at = (x: number, y: number, z: number): XY => [mx + (x * cy + z * sy) * scale, my + (y * cp + (z * cy - x * sy) * sp - pose.lift * 8) * scale];
  const slab = (outline: XY[], half: number, colour: string) => {
    g.strokeStyle = colour;
    g.fillStyle = c.page;
    outline.forEach((a, i) => {
      const b = outline[(i + 1) % outline.length];
      const side = [at(...a, half), at(...b, half), at(...b, -half), at(...a, -half)];
      const area = side.reduce((sum, p, n) => sum + p[0] * side[(n + 1) % 4][1] - side[(n + 1) % 4][0] * p[1], 0);
      if (area >= 0) return;
      poly(g, side);
      g.fill();
      g.stroke();
    });
    poly(g, outline.map((p) => at(...p, half)));
    g.fill();
    g.stroke();
  };
  slab([[-72, 112], [72, 112], [72, 134], [-72, 134]], 9, c.muted);
  g.strokeStyle = c.line;
  for (let x = -64; x <= 64; x += 8) {
    g.beginPath();
    g.moveTo(...at(x, 118, 9));
    g.lineTo(...at(x, 134, 9));
    g.stroke();
  }
  slab([[-98, -116], [-88, -126], [88, -126], [98, -116], [98, 114], [-98, 114]], HALF, live ? c.text : c.muted);

  // Its name down the spine, for when the face is turned away or covered.
  if (sy > 0.3) {
    const [o, down, deep] = [at(-98, 0, 0), at(-98, 1, 0), at(-98, 0, 1)];
    g.save();
    g.transform(down[0] - o[0], down[1] - o[1], o[0] - deep[0], o[1] - deep[1], o[0], o[1]);
    g.globalAlpha = Math.min(1, (sy - 0.3) / 0.3);
    g.fillStyle = c.text;
    g.font = `500 17px ${c.ui}`;
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(name, -98, 0.5);
    if (paused) {
      g.fillStyle = c.muted;
      g.font = `14px ${c.ui}`;
      g.textAlign = "right";
      g.fillText("Paused", 98, 0.5);
    }
    g.restore();
  }

  // The face is flat, so all that's on it is drawn through one slanted frame.
  const [o, x, y] = [at(0, 0, HALF), at(1, 0, HALF), at(0, 1, HALF)];
  g.save();
  g.transform(x[0] - o[0], x[1] - o[1], y[0] - o[0], y[1] - o[1], o[0], o[1]);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.strokeStyle = c.line;
  for (let i = 0; i < 4; i++) {
    g.beginPath();
    g.moveTo(-46, -116 + i * 6);
    g.lineTo(46, -116 + i * 6);
    g.stroke();
  }
  g.strokeStyle = live ? c.green : c.muted;
  g.beginPath();
  g.roundRect(-82, -86, 164, 168, 7);
  g.moveTo(-82, 48);
  g.lineTo(82, 48);
  g.stroke();
  g.fillStyle = live ? c.green : c.text;
  g.font = `500 15px ${c.ui}`;
  g.fillText(name, 0, paused ? 59 : 65.5);
  if (paused) {
    g.fillStyle = c.muted;
    g.font = `11px ${c.ui}`;
    g.fillText("Paused", 0, 73);
  }
  g.strokeStyle = c.muted;
  poly(g, [[-7, 93], [7, 93], [0, 103]]);
  g.stroke();
  g.translate(0, -18);
  PICTURES[game](g, c, pose.time, pose.awake);
  g.restore();
}
