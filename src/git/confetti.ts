// A burst of confetti when a push lands, as confetti.rs threw it: from a
// point (the push button), or, with none, a shower over the whole window.
// Drawn on a canvas above everything that takes no clicks.

const LASTS = 2.6;
const SHOWER_LASTS = 4.2;
const PIECES = 90;
const GRAVITY = 900;
const COLORS = ["#ff5d5d", "#ffb84d", "#ffe14d", "#5ddc7a", "#4db8ff", "#9d7dff", "#ff7dd1"];

interface Piece {
  /** Off the origin in pixels, or, across the window, as fractions of it. */
  start: [number, number];
  velocity: [number, number];
  size: [number, number];
  color: string;
  spin: number;
  phase: number;
  /** How much the air slows it: paper flutters down, it doesn't fall. */
  drag: number;
}

const range = (low: number, high: number) => low + (high - low) * Math.random();

export function throwConfetti(from: { x: number; y: number } | null) {
  const count = from ? PIECES : PIECES * 2;
  const pieces: Piece[] = Array.from({ length: count }, () => {
    let start: [number, number];
    let velocity: [number, number];
    if (from) {
      // Mostly upward, fanned either side.
      const angle = -Math.PI / 2 + range(-1, 1);
      const speed = range(380, 820);
      start = [0, 0];
      velocity = [Math.cos(angle) * speed, Math.sin(angle) * speed];
    } else {
      // Above the top edge, staggered so they arrive over a moment.
      start = [range(0, 1), range(-0.5, 0)];
      velocity = [range(-160, 160), range(0, 250)];
    }
    return {
      start,
      velocity,
      size: [range(5, 9), range(3, 6)],
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      spin: range(6, 16),
      phase: range(0, Math.PI * 2),
      drag: range(1.4, 2.4),
    };
  });
  const lasts = from ? LASTS : SHOWER_LASTS;
  const canvas = document.createElement("canvas");
  canvas.className = "git-confetti";
  const ratio = window.devicePixelRatio || 1;
  const fit = () => {
    canvas.width = innerWidth * ratio;
    canvas.height = innerHeight * ratio;
  };
  fit();
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d")!;
  const began = performance.now();
  const frame = () => {
    const t = (performance.now() - began) / 1000;
    if (t >= lasts) return canvas.remove();
    if (canvas.width !== innerWidth * ratio) fit();
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    ctx.globalAlpha = Math.min(1, (lasts - t) / 0.6);
    for (const p of pieces) {
      // Drag-damped flight: v·(1−e^(−kt))/k, with gravity settling to a terminal speed.
      const k = p.drag;
      const flown = (1 - Math.exp(-k * t)) / k;
      const terminal = GRAVITY / k;
      const x = p.velocity[0] * flown + Math.sin(t * 3 + p.phase) * 14;
      const y = p.velocity[1] * flown + terminal * (t - flown);
      // Turning over: its width narrows and widens as it spins.
      const turn = Math.max(0.15, Math.abs(Math.cos(t * p.spin + p.phase)));
      const w = p.size[0] * turn;
      const h = p.size[1];
      const ox = from ? from.x + p.start[0] : innerWidth * p.start[0];
      const oy = from ? from.y + p.start[1] : innerHeight * p.start[1];
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.roundRect(ox + x - w / 2, oy + y - h / 2, w, h, 1);
      ctx.fill();
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
