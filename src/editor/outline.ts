/* Rounded outlines around stacked boxes, such as the lines of a selection. */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

type Point = [x: number, y: number];

/**
 * One closed path around each run of `boxes` that touch, in the coordinates of
 * the run's bounding box. Boxes come top to bottom and as tall as their text,
 * so each is first grown to fill its `lineHeight`.
 */
export function outline(boxes: Box[], lineHeight: number, radius: number): { box: Box; path: string }[] {
  const runs: Box[][] = [];
  for (const { left, top, right, bottom } of boxes) {
    const pad = Math.max(0, (lineHeight - (bottom - top)) / 2);
    const box = { left, top: top - pad, right, bottom: bottom + pad };
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (last && Math.abs(box.top - last.top) < 1 && box.left <= last.right + 1 && box.right >= last.left - 1) {
      // Another stretch of the same line.
      last.left = Math.min(last.left, box.left);
      last.right = Math.max(last.right, box.right);
      continue;
    }
    // Neighbouring lines meet exactly, whatever the rounding; a block drawn between them keeps them apart.
    const meets = last && box.top > last.top + 1 && box.top - last.bottom < lineHeight * 0.25;
    if (meets) last.bottom = box.top = (last.bottom + box.top) / 2;
    if (meets && box.left < last.right && box.right > last.left) run.push(box);
    else runs.push([box]);
  }
  return runs.map((run) => {
    const box = {
      left: Math.min(...run.map((b) => b.left)),
      top: run[0].top,
      right: Math.max(...run.map((b) => b.right)),
      bottom: run[run.length - 1].bottom,
    };
    const points: Point[] = [];
    for (const b of run) points.push([b.right, b.top], [b.right, b.bottom]);
    for (const b of [...run].reverse()) points.push([b.left, b.bottom], [b.left, b.top]);
    return { box, path: rounded(points.map(([x, y]) => [x - box.left, y - box.top]), radius) };
  });
}

/** A closed path through `points`, each corner eased by up to `radius`. */
function rounded(points: Point[], radius: number): string {
  const same = (a: Point, b: Point) => Math.abs(a[0] - b[0]) < 0.1 && Math.abs(a[1] - b[1]) < 0.1;
  const apart = points.filter((p, i) => !same(p, points[(i + 1) % points.length]));
  const corners = apart.filter((p, i) => {
    const before = apart[(i + apart.length - 1) % apart.length];
    const after = apart[(i + 1) % apart.length];
    return Math.abs((p[0] - before[0]) * (after[1] - p[1]) - (p[1] - before[1]) * (after[0] - p[0])) > 0.01;
  });
  const n = (value: number) => String(Math.round(value * 100) / 100);
  const toward = (from: Point, to: Point) => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const by = Math.min(radius, length / 2) / length;
    return `${n(from[0] + (to[0] - from[0]) * by)} ${n(from[1] + (to[1] - from[1]) * by)}`;
  };
  const path = corners.map((p, i) => {
    const before = corners[(i + corners.length - 1) % corners.length];
    const after = corners[(i + 1) % corners.length];
    return `${i ? "L" : "M"}${toward(p, before)}Q${n(p[0])} ${n(p[1])} ${toward(p, after)}`;
  });
  return path.length ? `${path.join("")}Z` : "";
}
