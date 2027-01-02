// The marble chain: it rolls along a spiral towards the well in the middle;
// marbles shot into it clear runs of three or more. Clearing the chain goes up
// a level; one marble reaching the well ends it. Plain fields throughout, so a
// game can be put away as JSON and picked up again.

const TAU = Math.PI * 2;
export type Point = [number, number];

/** The track around the shooter at the origin, about 2 across, by length along it. */
export const TRACK = (() => {
  const points: { p: Point; s: number }[] = [];
  let length = 0;
  for (let i = 0; i <= 900; i++) {
    const k = i / 900;
    const a = -Math.PI * 0.92 + k * TAU * 1.86;
    const r = 1 - 0.5 * k;
    const p: Point = [Math.cos(a) * r, Math.sin(a) * r * 0.71 * (1 + 0.1 * k)];
    if (i) length += Math.hypot(p[0] - points[i - 1].p[0], p[1] - points[i - 1].p[1]);
    points.push({ p, s: length });
  }
  return { points, length };
})();

export function along(s: number): Point {
  const { points } = TRACK;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].s < s) lo = mid + 1;
    else hi = mid;
  }
  return points[lo].p;
}

/** A marble's width, the shot's speed, and how long a cleared one takes to go. */
export const SIZE = 0.098;
const SHOT = 2.6;
export const POP = 0.4;
export const COLOURS = 5;

export interface Marble {
  c: number;
  /** How far it is from its place in the chain, closing. */
  off: number;
}

const silent = () => {};

export class Marbles {
  /** Told of what happens as it does. */
  hear: (what: "shoot" | "hit" | "pop" | "swap" | "level" | "over", chained?: number) => void = silent;
  /** The front one first. */
  chain: Marble[] = [];
  /** How far the front of the chain has rolled. */
  head = 0;
  level = 1;
  score = 0;
  time = 0;
  aim = -Math.PI / 2;
  current = 0;
  next = 0;
  shot: { x: number; y: number; vx: number; vy: number; c: number } | null = null;
  pops: { p: Point; c: number; at: number }[] = [];
  over = false;

  constructor(private random: () => number = Math.random) {
    this.fill();
  }

  /** What to keep of a game put away. */
  save(): object {
    const { random: _, hear: __, ...fields } = this;
    return fields;
  }
  static from(saved: object): Marbles {
    return Object.assign(new Marbles(), saved);
  }

  private pick(from: number): number {
    return Math.floor(this.random() * from);
  }

  private fill() {
    const colours = Math.min(COLOURS, 3 + Math.floor(this.level / 2));
    const count = Math.min(80, 30 + this.level * 6);
    this.chain = [];
    let c = this.pick(colours);
    for (let i = 0; i < count; i++) {
      // Often the same again, but never three: those are yours to make.
      const two = i > 1 && this.chain[i - 1].c === c && this.chain[i - 2].c === c;
      if (two || this.random() < 0.55) c = (c + 1 + this.pick(colours - 1)) % colours;
      this.chain.push({ c, off: 0 });
    }
    // It rolls in from the start of the track.
    this.head = 0;
    this.current = this.ammo();
    this.next = this.ammo();
  }

  /** A colour still in the chain. */
  private ammo(): number {
    const left = [...new Set(this.chain.map((m) => m.c))];
    return left.length ? left[this.pick(left.length)] : 0;
  }

  /** Where marble `i` is along the track; below 0 it hasn't rolled in yet. */
  at(i: number): number {
    return this.head - i * SIZE + this.chain[i].off;
  }

  /** Quick until a good part is in, then steady; slower near the well. */
  private get pace(): number {
    const in_ = TRACK.length * 0.34;
    if (this.head < in_) return 0.14 + 0.9 * (1 - this.head / in_);
    return (0.032 + this.level * 0.005) * (this.head > TRACK.length * 0.85 ? 0.65 : 1);
  }

  shoot() {
    if (this.shot || this.over) return;
    const [vx, vy] = [Math.cos(this.aim), Math.sin(this.aim)];
    this.shot = { x: vx * 0.17, y: vy * 0.17, vx, vy, c: this.current };
    this.current = this.next;
    this.next = this.ammo();
    this.hear("shoot");
  }

  swap() {
    this.hear("swap");
    [this.current, this.next] = [this.next, this.current];
  }

  tick(dt: number) {
    if (this.over) return;
    this.time += dt;
    this.head += dt * this.pace;
    for (const m of this.chain) m.off *= Math.exp(-dt * 9);
    this.pops = this.pops.filter((p) => this.time - p.at < POP);
    if (this.chain.length && this.at(0) >= TRACK.length) {
      this.over = true;
      this.hear("over");
      return;
    }
    this.fly(dt);
    if (!this.chain.length && !this.pops.length) {
      this.level++;
      this.hear("level");
      this.score += 500;
      this.fill();
    }
  }

  private fly(dt: number) {
    const shot = this.shot;
    if (!shot) return;
    // In steps shorter than a marble, so it can't pass through one.
    const steps = Math.max(1, Math.ceil((SHOT * dt) / (SIZE * 0.3)));
    for (let n = 0; n < steps; n++) {
      shot.x += (shot.vx * SHOT * dt) / steps;
      shot.y += (shot.vy * SHOT * dt) / steps;
      for (let i = 0; i < this.chain.length; i++) {
        const s = this.at(i);
        if (s < 0) break;
        const p = along(s);
        if (Math.hypot(p[0] - shot.x, p[1] - shot.y) >= SIZE * 0.85) continue;
        // In front of the one it hit, or behind, by which side it came from.
        const ahead = along(Math.min(TRACK.length, s + SIZE * 0.5));
        const behind = along(Math.max(0, s - SIZE * 0.5));
        const front = Math.hypot(ahead[0] - shot.x, ahead[1] - shot.y) < Math.hypot(behind[0] - shot.x, behind[1] - shot.y);
        this.shot = null;
        this.insert(front ? i : i + 1, shot.c);
        return;
      }
    }
    if (Math.hypot(shot.x, shot.y) > 1.4) this.shot = null;
  }

  /** Puts a marble into the chain, pushing those ahead on, and clears what it completes. */
  insert(i: number, c: number) {
    this.chain.splice(i, 0, { c, off: 0 });
    this.head += SIZE;
    for (let k = 0; k < i; k++) this.chain[k].off -= SIZE;
    this.hear("hit");
    this.clear(i, 1);
    // Nothing of a colour that's gone stays loaded.
    const left = new Set(this.chain.map((m) => m.c));
    if (left.size && !left.has(this.current)) this.current = this.ammo();
    if (left.size && !left.has(this.next)) this.next = this.ammo();
  }

  private clear(i: number, chained: number) {
    const c = this.chain[i].c;
    let a = i;
    let b = i;
    while (this.chain[a - 1]?.c === c) a--;
    while (this.chain[b + 1]?.c === c) b++;
    const n = b - a + 1;
    if (n < 3) return;
    for (let k = a; k <= b; k++) if (this.at(k) >= 0) this.pops.push({ p: along(this.at(k)), c, at: this.time });
    this.chain.splice(a, n);
    this.score += n * 10 * chained;
    this.hear("pop", chained);
    // What was ahead rolls back to close the gap.
    this.head -= n * SIZE;
    for (let k = 0; k < a; k++) this.chain[k].off += n * SIZE;
    // Ends that meet and match go too.
    if (a > 0 && a < this.chain.length && this.chain[a - 1].c === this.chain[a].c) this.clear(a, chained + 1);
  }
}
