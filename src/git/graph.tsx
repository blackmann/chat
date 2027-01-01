import type { GraphRow } from "./types";

/** One lane's width, and the room either side of them all (core's graph::paint). */
export const LANE = 14;
export const PAD = 10;
export const graphWidth = (lanes: number) => PAD * 2 + LANE * Math.max(1, lanes);

const x = (lane: number) => PAD + LANE * lane + LANE / 2;
export const laneColor = (color: number) => `var(--lane-${color % 8})`;

/** A line that leaves vertically, bends, and arrives vertically. */
function curve(x1: number, y1: number, x2: number, y2: number) {
  if (x1 === x2) return `M${x1} ${y1}L${x2} ${y2}`;
  const dy = (y2 - y1) * 0.62;
  return `M${x1} ${y1}C${x1} ${y1 + dy} ${x2} ${y2 - dy} ${x2} ${y2}`;
}

/**
 * One row of the commit graph: lanes passing through, lanes joining this
 * commit's node from above, lines leaving it towards its parents, and the
 * node (a ring for a merge, circled for HEAD). Rows stack seamlessly.
 */
export function GraphCell({ row, width, height, head, fill }: { row: GraphRow; width: number; height: number; head: boolean; fill: string }) {
  const mid = height / 2;
  const cx = x(row.lane);
  const color = laneColor(row.color);
  const r = row.merge ? 3.5 : 4.5;
  return (
    <svg className="graph-cell" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden>
      {row.segs.map((seg, i) => {
        const d =
          seg.kind === "pass" ? curve(x(seg.lane), 0, x(seg.lane), height) : seg.kind === "join" ? curve(x(seg.from), 0, cx, mid) : curve(cx, mid, x(seg.to), height);
        return <path key={i} d={d} stroke={laneColor(seg.color)} strokeWidth={1.6} fill="none" />;
      })}
      {head && <circle cx={cx} cy={mid} r={7} stroke={color} strokeWidth={1} fill="none" />}
      {row.merge ? <circle cx={cx} cy={mid} r={r - 0.5} fill={fill} stroke={color} strokeWidth={1} /> : <circle cx={cx} cy={mid} r={r} fill={color} />}
    </svg>
  );
}
