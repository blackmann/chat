// The games' pictures, in the line drawing pen.ts sets out.
import { isWhite, type Puzzle } from "./chess";
import { along, POP, SIZE, TRACK, type Marbles } from "./marbles";
import { Camera, poly, TAU, type Ctx, type Frame, type XY } from "./pen";
import { laneAt, type Typing } from "./typing";

// ── Chess ───────────────────────────────────────────────────────────────────

const PIECES: Record<string, XY[]> = {
  p: [[0.3, 0], [0.3, 0.1], [0.2, 0.18], [0.11, 0.5], [0.18, 0.55], [0.1, 0.6], [0.17, 0.7], [0.17, 0.82], [0.07, 0.93], [0, 0.95]],
  r: [[0.34, 0], [0.34, 0.12], [0.24, 0.22], [0.2, 0.72], [0.28, 0.8], [0.28, 1.05], [0.2, 1.05]],
  n: [[0.34, 0], [0.34, 0.12], [0.25, 0.22], [0.22, 0.32]],
  b: [[0.33, 0], [0.33, 0.12], [0.22, 0.22], [0.11, 0.72], [0.2, 0.78], [0.1, 0.84], [0.17, 0.98], [0.14, 1.14], [0.04, 1.28], [0.06, 1.33], [0, 1.37]],
  q: [[0.36, 0], [0.36, 0.13], [0.24, 0.24], [0.12, 0.92], [0.22, 0.99], [0.13, 1.06], [0.25, 1.36], [0.17, 1.32]],
  k: [[0.36, 0], [0.36, 0.13], [0.25, 0.24], [0.14, 0.98], [0.24, 1.05], [0.15, 1.12], [0.22, 1.42], [0.1, 1.5], [0, 1.52]],
};
const HORSE: XY[] = [[-0.2, 0.3], [-0.2, 0.55], [-0.06, 0.74], [-0.28, 0.68], [-0.35, 0.8], [-0.16, 1.02], [-0.06, 1.18], [0, 1.08], [0.16, 0.98], [0.24, 0.72], [0.22, 0.3]];
const PIECE = 1.12;

export function chessCamera(w: number, h: number, yaw: number): Camera {
  const scale = Math.min(w / 10.4, h / 9.6);
  return new Camera(yaw, 0.95, w / 2, h / 2 + scale * 0.3, scale);
}

/** A square's place on the board, whose near side is the player's. */
const seat = (puzzle: Puzzle, x: number, y: number): XY => (puzzle.white ? [x - 3.5, y - 3.5] : [3.5 - x, 3.5 - y]);

/** The square under the pointer: one the piece picked up can go to, else the piece there (by its body, too), else the square. */
export function squareAt(puzzle: Puzzle, camera: Camera, px: number, py: number): number | null {
  const [fx, fy] = camera.floor(px, py).map((v) => Math.floor(v + 4));
  const on = fx >= 0 && fx < 8 && fy >= 0 && fy < 8;
  const floor = on ? (puzzle.white ? fy * 8 + fx : (7 - fy) * 8 + 7 - fx) : null;
  if (floor !== null && puzzle.targets().includes(floor)) return floor;
  let found: number | null = null;
  let front = -Infinity;
  puzzle.board.forEach((piece, i) => {
    if (!piece) return;
    const [x, y] = camera.at(...seat(puzzle, i % 8, i >> 3));
    const profile = PIECES[piece.toLowerCase()];
    const tall = (piece.toLowerCase() === "n" ? 1.3 : profile[profile.length - 1][1]) * PIECE * camera.rise * camera.scale;
    const wide = 0.32 * camera.scale;
    if (Math.abs(px - x) < wide && py < y + wide * camera.depth && py > y - tall && y > front) {
      found = i;
      front = y;
    }
  });
  return found ?? floor;
}

export function drawChess({ g, c }: Frame, puzzle: Puzzle, camera: Camera) {
  const k = camera.scale;
  g.strokeStyle = c.muted;
  g.fillStyle = c.page;
  camera.box(g, -4.3, -4.3, -0.5, 8.6, 8.6, 0.48);
  const tile = (x: number, y: number) => {
    const [sx, sy] = seat(puzzle, x, y);
    poly(g, [camera.at(sx - 0.5, sy - 0.5), camera.at(sx + 0.5, sy - 0.5), camera.at(sx + 0.5, sy + 0.5), camera.at(sx - 0.5, sy + 0.5)]);
  };
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 8; x++) {
      tile(x, y);
      if ((x + y) % 2) {
        g.fillStyle = c.line;
        g.globalAlpha = 0.6;
        g.fill();
      }
      g.globalAlpha = 0.4;
      g.stroke();
      g.globalAlpha = 1;
    }
  const wash = (at: number, colour: string, alpha: number) => {
    tile(at % 8, at >> 3);
    g.fillStyle = colour;
    g.globalAlpha = alpha;
    g.fill();
    g.globalAlpha = 1;
  };
  puzzle.last?.forEach((at) => wash(at, c.green, 0.18));
  if (puzzle.slide?.back) wash(puzzle.slide.to, c.red, 0.3);
  if (puzzle.selected !== null) wash(puzzle.selected, c.green, 0.4);
  // Where the piece picked up can go: a dot, or a ring around what it takes.
  for (const at of puzzle.targets()) {
    const [x, y] = camera.at(...seat(puzzle, at % 8, at >> 3));
    const r = (puzzle.board[at] ? 0.43 : 0.12) * k;
    g.beginPath();
    g.ellipse(x, y, r, r * camera.depth, 0, 0, TAU);
    if (puzzle.board[at]) {
      g.strokeStyle = c.green;
      g.stroke();
    } else {
      g.fillStyle = c.green;
      g.fill();
    }
  }

  const pieces = puzzle.board.flatMap((piece, i) => {
    if (!piece) return [];
    const [x, y] = seat(puzzle, ...puzzle.place(i));
    return [{ piece, x, y, held: puzzle.selected === i, far: x * camera.sin + y * camera.cos }];
  });
  pieces.sort((a, b) => a.far - b.far);
  for (const { piece, x, y, held } of pieces) {
    const white = isWhite(piece);
    const kind = piece.toLowerCase();
    const lift = held ? 0.22 : 0;
    g.fillStyle = white ? c.page : c.line;
    g.strokeStyle = held ? c.green : white ? c.text : c.muted;
    camera.lathe(g, PIECES[kind], x, y, lift, PIECE);
    const [X, Y] = camera.at(x, y, lift);
    const u = k * PIECE;
    if (kind === "n") {
      const facing = white === puzzle.white ? 1 : -1;
      const up = camera.rise + 0.25;
      poly(g, HORSE.map(([a, b]) => [X + a * u * facing, Y - b * u * up + u * 0.05]));
      g.fill();
      g.stroke();
      g.beginPath();
      g.arc(X - 0.1 * u * facing, Y - 0.9 * u * up, 1.2, 0, TAU);
      g.stroke();
    } else if (kind === "q") {
      // A crown: points around the rim, the near ones over the far.
      for (const a of [-1.57, -2.6, -0.54, 2.6, 0.54, 1.57]) {
        const [rx, ry] = [X + Math.cos(a) * 0.25 * u, Y - 1.36 * u * camera.rise + Math.sin(a) * 0.25 * u * camera.depth];
        g.beginPath();
        g.moveTo(rx - 0.07 * u, ry);
        g.lineTo(rx, ry - 0.17 * u);
        g.lineTo(rx + 0.07 * u, ry);
        g.fill();
        g.stroke();
        g.beginPath();
        g.arc(rx, ry - 0.2 * u, 0.045 * u, 0, TAU);
        g.fill();
        g.stroke();
      }
    } else if (kind === "b") {
      // The cut in its mitre.
      g.beginPath();
      g.moveTo(X + 0.02 * u, Y - 1.0 * u * camera.rise);
      g.lineTo(X + 0.11 * u, Y - 1.2 * u * camera.rise);
      g.stroke();
    } else if (kind === "k") {
      const top = Y - 1.52 * u * camera.rise;
      g.beginPath();
      g.moveTo(X, top);
      g.lineTo(X, top - u * 0.26);
      g.moveTo(X - u * 0.09, top - u * 0.16);
      g.lineTo(X + u * 0.09, top - u * 0.16);
      g.stroke();
    }
  }
}

// ── Typing ──────────────────────────────────────────────────────────────────

const ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
const INSET = [0, 0.35, 0.6, 1.05];

export function drawTyping({ g, w, h, c }: Frame, game: Typing, yaw: number) {
  const scale = Math.min(w / 13.5, h / 11.5);
  const camera = new Camera(yaw, 0.95, w / 2, h - scale * 3.6, scale);
  const since = game.time - game.landed;
  g.fillStyle = c.page;
  g.strokeStyle = since < 0.35 ? c.red : c.muted;
  camera.box(g, -5.6, -2.3, -0.5, 11.2, 5.5, 0.45);
  const floor = Math.min(...[-5.6, 5.6].map((x) => camera.at(x, -2.3)[1]));
  ROWS.forEach((row, j) =>
    [...row].forEach((ch, i) => {
      const lit = game.lit(ch);
      const [x, y, top] = [-5.2 + INSET[j] + i * 1.02, -2 + j * 1.02, 0.27 - lit * 0.25];
      g.fillStyle = c.page;
      g.strokeStyle = lit ? c.green : c.muted;
      camera.box(g, x, y, -0.05, 0.84, 0.84, 0.32 - lit * 0.25);
      if (lit) {
        poly(g, [camera.at(x, y, top), camera.at(x + 0.84, y, top), camera.at(x + 0.84, y + 0.84, top), camera.at(x, y + 0.84, top)]);
        g.globalAlpha = lit * 0.35;
        g.fillStyle = c.green;
        g.fill();
        g.globalAlpha = 1;
      }
      g.fillStyle = lit ? c.green : c.quiet;
      g.font = `${Math.max(7, scale * 0.24)}px ${c.mono}`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(ch.toUpperCase(), ...camera.at(x + 0.42, y + 0.42, top));
    }),
  );
  g.fillStyle = c.page;
  g.strokeStyle = c.muted;
  camera.box(g, -2.6, 2.1, -0.05, 5.2, 0.84, 0.32);

  const size = Math.max(11, Math.min(16, w / 46));
  g.font = `${size}px ${c.mono}`;
  g.textAlign = "left";
  const letter = g.measureText("m").width;
  const pad = size * 0.65;
  const deep = size * 0.38;
  const tall = size * 1.75;
  for (const word of game.words) {
    const wide = letter * word.text.length;
    const x = Math.max(pad + 2, Math.min(w - wide - pad - deep - 2, laneAt(word.lane) * w - wide / 2));
    const y = tall / 2 + deep + 2 + word.y * (floor - tall - deep);
    const [l, r, t, b] = [x - pad, x + wide + pad, y - tall / 2, y + tall / 2];
    g.globalAlpha = Math.min(1, word.y * 14);
    g.strokeStyle = word.typed ? c.green : word.y > 0.75 ? c.red : c.muted;
    g.fillStyle = c.page;
    poly(g, [[l, t], [l + deep, t - deep], [r + deep, t - deep], [r + deep, b - deep], [r, b], [l, b]]);
    g.fill();
    g.stroke();
    g.beginPath();
    g.moveTo(l, t);
    g.lineTo(r, t);
    g.lineTo(r, b);
    g.moveTo(r, t);
    g.lineTo(r + deep, t - deep);
    g.stroke();
    [...word.text].forEach((ch, i) => {
      g.fillStyle = i < word.typed ? c.green : c.text;
      g.fillText(ch, x + i * letter, y);
    });
    g.globalAlpha = 1;
  }
}

// ── Marbles ─────────────────────────────────────────────────────────────────

export const marblesCamera = (w: number, h: number, yaw: number) => new Camera(yaw, 0.95, w / 2, h / 2, Math.min(w / 2.2, h / 1.42));

/** A marble, with seams of its own as well as a colour, so colour is never the only way to tell them apart. */
export function marble(g: Ctx, page: string, colour: string, c: number, x: number, y: number, r: number, roll: number) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fillStyle = page;
  g.fill();
  g.globalAlpha = 0.16;
  g.fillStyle = colour;
  g.fill();
  g.globalAlpha = 1;
  g.strokeStyle = colour;
  g.stroke();
  const seam = (narrow: number, turn: number) => {
    g.beginPath();
    g.ellipse(x, y, r, Math.abs(narrow) * r, turn, 0, TAU);
    g.stroke();
  };
  g.globalAlpha = 0.75;
  if (c === 0) seam(Math.cos(roll), 0.5);
  else if (c === 1) {
    seam(Math.cos(roll), 0.5);
    seam(Math.sin(roll), 0.5);
  } else if (c === 2) {
    g.beginPath();
    g.arc(x, y, r * 0.45, 0, TAU);
    g.stroke();
  } else if (c === 3) {
    seam(0.3, roll);
    seam(0.3, roll + Math.PI / 2);
  }
  g.globalAlpha = 1;
}

export function drawMarbles({ g, c }: Frame, game: Marbles, camera: Camera) {
  const hues = [c.green, c.blue, c.red, c.amber, c.purple];
  const r = (SIZE * camera.scale) / 2;
  const ball = (colour: number, x: number, y: number, roll = 0, size = r) => marble(g, c.page, hues[colour], colour, x, y - size * 0.5, size * 0.97, roll);

  g.strokeStyle = c.line;
  const points = TRACK.points;
  for (const side of [-1, 1]) {
    g.beginPath();
    for (let i = 0; i < points.length; i += 4) {
      const [p, a, b] = [points[i].p, points[Math.max(0, i - 4)].p, points[Math.min(points.length - 1, i + 4)].p];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const off = (side * SIZE * 0.62) / (Math.hypot(dx, dy) || 1);
      const [x, y] = camera.at(p[0] - dy * off, p[1] + dx * off);
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    }
    g.stroke();
  }
  // The well, which reddens as the chain nears it.
  const [wx, wy] = camera.at(...along(TRACK.length));
  const near = game.head > TRACK.length * 0.85;
  g.strokeStyle = near ? c.red : c.muted;
  g.fillStyle = c.page;
  for (let i = 0; i < 4; i++) {
    const wide = r * (1.7 - i * 0.35);
    g.globalAlpha = 1 - i * 0.2;
    g.beginPath();
    g.ellipse(wx, wy + i * r * 0.25, wide, wide * camera.depth, 0, 0, TAU);
    if (!i) g.fill();
    g.stroke();
  }
  g.globalAlpha = 1;

  const shooter = () => {
    const o = camera.at(0, 0);
    const out = (d: number) => camera.at(Math.cos(game.aim) * d, Math.sin(game.aim) * d);
    g.strokeStyle = c.quiet;
    g.save();
    g.setLineDash([2, 6]);
    g.beginPath();
    g.moveTo(...o);
    g.lineTo(...out(0.42));
    g.stroke();
    g.restore();
    g.strokeStyle = c.text;
    g.fillStyle = c.page;
    camera.lathe(g, [[0.13, 0], [0.13, 0.03], [0.1, 0.05], [0.1, 0.09], [0.06, 0.12]], 0, 0);
    const tip = out(0.17);
    const angle = Math.atan2(tip[1] - o[1], tip[0] - o[0]);
    const [nx, ny] = [-Math.sin(angle) * r * 0.75, Math.cos(angle) * r * 0.75];
    const up = 0.08 * camera.scale * camera.rise;
    poly(g, [[o[0] + nx, o[1] + ny - up], [tip[0] + nx, tip[1] + ny - up], [tip[0] - nx, tip[1] - ny - up], [o[0] - nx, o[1] - ny - up]]);
    g.fill();
    g.stroke();
    if (!game.shot) ball(game.current, tip[0], tip[1] - up + r * 0.5, game.aim);
    ball(game.next, o[0], o[1] - up, 0, r * 0.55);
  };
  const middle = camera.at(0, 0)[1];
  const chain = game.chain.flatMap((m, i) => {
    const s = game.at(i);
    return s < 0 ? [] : [{ c: m.c, s, p: camera.at(...along(s)) }];
  });
  chain.sort((a, b) => a.p[1] - b.p[1]);
  let shown = false;
  for (const m of chain) {
    if (!shown && m.p[1] > middle) {
      shooter();
      shown = true;
    }
    ball(m.c, m.p[0], m.p[1], m.s / (SIZE / 2));
  }
  if (!shown) shooter();
  if (game.shot) ball(game.shot.c, ...camera.at(game.shot.x, game.shot.y), game.time * 12);
  for (const pop of game.pops) {
    const t = (game.time - pop.at) / POP;
    const [x, y] = camera.at(...pop.p);
    g.strokeStyle = hues[pop.c];
    g.globalAlpha = Math.max(0, 1 - t);
    g.beginPath();
    g.arc(x, y - r * 0.5, r * (1 + t * 1.2), 0, TAU);
    g.stroke();
    g.globalAlpha = 1;
  }
}
