// The dashboard's drawings (dashboard.rs's painting), in SVG: the daily
// rhythm's clock, the spend chart, sparklines, limit pressure and code changed.
import { useLayoutEffect, useRef, useState } from "react";
import { fmtMoney, hourName, monthName, amount, niceStep, parseDate, spendAt } from "./format";
import type { Spend, Stats, Week } from "./types";

const TAU = Math.PI * 2;
/** `a` blended toward `b` by `t`, as dashboard.rs's mix. */
export const mix = (a: string, b: string, t: number) => `color-mix(in srgb, var(--${b}) ${Math.round(t * 100)}%, var(--${a}))`;
const alpha = (c: string, a: number) => `color-mix(in srgb, var(--${c}) ${Math.round(a * 100)}%, transparent)`;

export const CLOCK = 212;
export const SPEND_H = 210;
export const TRIO_H = 104;

// ── Daily rhythm ────────────────────────────────────────────────────────────

/** Tokens (or turns) by the hour turns start, round a 24-hour clock, the
 *  hour under the pointer (else the peak) lit, and now in red. */
export function Rhythm({ s }: { s: Stats }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const shown = hovered ?? s.peak_hour;
  const size = CLOCK;
  const c = size / 2;
  const r1 = size / 2 - 2;
  const r0 = r1 * 0.42;
  const at = (a: number, r: number) => [c + Math.sin(a) * r, c - Math.cos(a) * r] as const;
  const max = Math.max(1, ...s.hours);
  const now = new Date();
  const nowAngle = ((now.getHours() + now.getMinutes() / 60) / 24) * TAU;
  const [nx0, ny0] = at(nowAngle, r0 - 8);
  const [nx1, ny1] = at(nowAngle, r1 + 3);
  const move = (e: React.PointerEvent) => {
    const b = box.current!.getBoundingClientRect();
    const dx = e.clientX - (b.left + b.width / 2);
    const dy = e.clientY - (b.top + b.height / 2);
    const r = Math.hypot(dx, dy);
    const hour = r > CLOCK * 0.2 && r < CLOCK * 0.56 ? Math.floor((((Math.atan2(dx, -dy) + TAU) % TAU) / TAU) * 24) % 24 : null;
    setHovered(hour);
  };
  return (
    <div className="dash-clock" style={{ width: CLOCK + 24, height: CLOCK + 24 }} onPointerMove={move} onPointerLeave={() => setHovered(null)}>
      <svg ref={box} width={size} height={size} style={{ position: "absolute", left: 12, top: 12 }} aria-hidden>
        <circle cx={c} cy={c} r={r1 - 0.5} fill="none" style={{ stroke: "var(--row-border)" }} />
        <circle cx={c} cy={c} r={r0 + (r1 - r0) / 2 - 0.5} fill="none" style={{ stroke: "var(--row-border)" }} />
        <circle cx={c} cy={c} r={r0 - 2.5} fill="none" style={{ stroke: "var(--border)" }} />
        {s.hours.map((v, h) => {
          const gap = 0.035;
          const a0 = (h / 24) * TAU + gap;
          const a1 = ((h + 1) / 24) * TAU - gap;
          const inner = r0 + 2;
          const outer = inner + (r1 - inner) * Math.max(v / max, 0.03);
          const [x0, y0] = at(a0, outer);
          const [x1, y1] = at(a1, outer);
          const [x2, y2] = at(a1, inner);
          const [x3, y3] = at(a0, inner);
          const lit = h === hovered || (hovered == null && h === s.peak_hour);
          return (
            <path
              key={h}
              d={`M${x0},${y0} A${outer},${outer} 0 0 1 ${x1},${y1} L${x2},${y2} A${inner},${inner} 0 0 0 ${x3},${y3} Z`}
              style={{ fill: lit ? "var(--blue)" : mix("row-border", "blue", 0.6) }}
            />
          );
        })}
        <line x1={nx0} y1={ny0} x2={nx1} y2={ny1} strokeWidth={2} style={{ stroke: "var(--red)" }} />
      </svg>
      {(
        [
          [0, "12a"],
          [6, "6a"],
          [12, "12p"],
          [18, "6p"],
        ] as const
      ).map(([h, t]) => {
        const a = (h / 24) * TAU;
        const r = CLOCK / 2 + 2;
        return (
          <div key={h} className="dash-clock-label" style={{ left: CLOCK / 2 + 12 + Math.sin(a) * r - 14, top: CLOCK / 2 + 12 - Math.cos(a) * r - 7 }}>
            {t}
          </div>
        );
      })}
      <div className="dash-clock-center">
        <div className="dash-small dash-muted">{hovered != null ? s.unit : "peak"}</div>
        <div className="dash-clock-value">{hovered != null ? amount(s.unit, s.hours[hovered]) : shown != null ? `${hourName(shown)}–${hourName((shown + 1) % 24)}` : "—"}</div>
        {hovered != null && <div className="dash-small dash-quiet">{`${hourName(hovered)}–${hourName((hovered + 1) % 24)}`}</div>}
      </div>
    </div>
  );
}

// ── Spend ───────────────────────────────────────────────────────────────────

const PAD = { left: 44, right: 72, top: 10, bottom: 22 };

/** This month's running total against last month's, projected to its end at the pace so far. */
export function SpendChart({ spend, projected, currency }: { spend: Spend; projected: number; currency: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [measure, width] = useWidth();
  const lastTotal = spend.last ? spend.last[0][spend.last[0].length - 1] : null;
  const top = Math.max(spend.this[spend.this.length - 1] ?? 0, projected, lastTotal ?? 0);
  const step = niceStep(top);
  const ymax = Math.max(Math.ceil(top / step) * step, step);
  const days = Math.max(spend.days, 2);
  const w = width - PAD.left - PAD.right;
  const h = SPEND_H - PAD.top - PAD.bottom;
  const x = (d: number) => PAD.left + (d / (days - 1)) * w;
  const y = (v: number) => PAD.top + (1 - v / ymax) * h;
  const monthShort = spend.month.slice(0, 3);
  const gridValues: number[] = [];
  for (let v = 0; v <= ymax + 1e-9; v += step) gridValues.push(v);
  const line = (values: number[], offset: number) => values.map((v, i) => `${x(i + offset)},${y(v)}`).join(" ");
  const from = Math.min(spend.from, spend.this.length);
  const thisPts = spend.this.slice(from);
  const lastPt = thisPts.length ? [x(spend.this.length - 1), y(spend.this[spend.this.length - 1])] : null;
  const ticks = [1, 8, 15, 22];
  if (spend.days - 22 >= 4) ticks.push(spend.days);

  // The two end labels, kept apart when the lines end close together, and clear of the dates.
  const endY = (value: number) => Math.min(PAD.top + (1 - Math.min(Math.max(value, 0), ymax) / ymax) * h, SPEND_H - PAD.bottom - 22);
  let projectedAt = projected;
  if (lastTotal != null && Math.abs(projected - lastTotal) / ymax < 0.12) projectedAt = projected + (projected >= lastTotal ? 0.12 * ymax : -0.12 * ymax);
  projectedAt = Math.min(Math.max(projectedAt, 0), ymax);

  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - b.left - PAD.left;
    const day = w > 0 && px >= -6 && px <= w + 6 ? Math.min(Math.max(Math.round((px / w) * (days - 1)), 0), days - 1) : null;
    setHover(day);
  };
  const readout =
    hover != null
      ? (() => {
          const main = spendAt(spend, hover);
          if (main == null) return null;
          const thisDay = spend.this[hover];
          const last = spend.last && hover >= spend.last[1] ? spend.last[0][hover] : undefined;
          return (
            <div className="dash-readout" style={{ left: PAD.left + 6 }}>
              <div className="dash-strong">{`${monthShort} ${hover + 1}${thisDay == null ? " · projected" : ""}`}</div>
              <div className="dash-muted">{`${fmtMoney(main, currency)}${last != null ? ` · ${spend.last_month.slice(0, 3)} ${fmtMoney(last, currency)}` : ""}`}</div>
            </div>
          );
        })()
      : null;
  const hoverValue = hover != null && hover >= spend.from ? spendAt(spend, hover) : null;

  return (
    <div className="dash-spend" ref={measure} style={{ height: SPEND_H }} onPointerMove={move} onPointerLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={SPEND_H} aria-hidden>
          {gridValues.map((v) => (
            <line key={v} x1={PAD.left} x2={PAD.left + w} y1={y(v)} y2={y(v)} style={{ stroke: "var(--row-border)" }} />
          ))}
          {spend.last && <polyline points={line(spend.last[0].slice(spend.last[1]), spend.last[1])} fill="none" strokeWidth={2} strokeDasharray="5 4" style={{ stroke: "var(--quiet)" }} />}
          {lastPt && (
            <>
              <polygon points={`${x(from)},${y(0)} ${line(thisPts, from)} ${lastPt[0]},${y(0)}`} style={{ fill: alpha("blue", 0.14) }} />
              <line x1={lastPt[0]} y1={lastPt[1]} x2={x(spend.days - 1)} y2={y(projected)} strokeWidth={2} strokeDasharray="1 4" style={{ stroke: alpha("text", 0.55) }} />
              <polyline points={line(thisPts, from)} fill="none" strokeWidth={2} strokeLinejoin="round" style={{ stroke: "var(--text)" }} />
              <Dot x={lastPt[0]} y={lastPt[1]} />
              {hover != null && <line x1={x(hover)} x2={x(hover)} y1={y(ymax)} y2={y(0)} style={{ stroke: alpha("muted", 0.6) }} />}
              {hover != null && hoverValue != null && <Dot x={x(hover)} y={y(hoverValue)} />}
            </>
          )}
        </svg>
      )}
      {gridValues.map((v) => (
        <div key={v} className="dash-axis-y" style={{ width: PAD.left - 8, top: y(v) - 7 }}>
          {fmtMoney(v, currency)}
        </div>
      ))}
      <div className="dash-axis-x" style={{ top: SPEND_H - PAD.bottom + 6, left: PAD.left, right: PAD.right }}>
        {ticks.map((day) => (
          <div key={day} style={{ left: `${((day - 1) / (days - 1)) * 100}%` }}>{`${monthShort} ${day}`}</div>
        ))}
      </div>
      {lastTotal != null && <EndLabel top={endY(lastTotal)} value={fmtMoney(Math.min(Math.max(lastTotal, 0), ymax), currency)} name={spend.last_month} />}
      {spend.this.length > 0 && <EndLabel top={endY(projectedAt)} value={fmtMoney(projectedAt, currency)} name="projected" strong />}
      {readout}
    </div>
  );
}

function Dot({ x, y }: { x: number; y: number }) {
  return (
    <>
      <circle cx={x} cy={y} r={5} style={{ fill: "var(--background)" }} />
      <circle cx={x} cy={y} r={3.5} style={{ fill: "var(--text)" }} />
    </>
  );
}

function EndLabel({ top, value, name, strong }: { top: number; value: string; name: string; strong?: boolean }) {
  return (
    <div className="dash-end" style={{ top: top - 8, width: PAD.right - 8 }}>
      <div className="dash-end-value" style={{ color: strong ? "var(--text)" : "var(--muted)" }}>
        {value}
      </div>
      <div className="dash-small dash-quiet">{name}</div>
    </div>
  );
}

// ── Small ones ──────────────────────────────────────────────────────────────

/** Thirty days of a project's activity, smoothed a little so it reads as a trend. */
export function Spark({ daily }: { daily: number[] }) {
  const W = 84;
  const H = 20;
  const max = Math.max(1, ...daily);
  const n = Math.max(daily.length, 2) - 1;
  let acc = 0;
  const points = daily
    .map((v, i) => {
      acc = i === 0 ? v : acc * 0.5 + v * 0.5;
      return `${(W * i) / n},${H - 2 - (H - 4) * (acc / max)}`;
    })
    .join(" ");
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
      <polyline points={points} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" style={{ stroke: "var(--muted)" }} />
    </svg>
  );
}

/** A bar's path standing on `base`, its top corners (or bottom, hanging) rounded. */
function bar(x: number, base: number, w: number, h: number, hanging = false): string | null {
  if (h <= 0) return null;
  const r = Math.min(3, h, w / 2);
  if (!hanging) {
    const top = base - h;
    return `M${x},${base} V${top + r} Q${x},${top} ${x + r},${top} H${x + w - r} Q${x + w},${top} ${x + w},${top + r} V${base} Z`;
  }
  const bottom = base + h;
  return `M${x},${base} V${bottom - r} Q${x},${bottom} ${x + r},${bottom} H${x + w - r} Q${x + w},${bottom} ${x + w},${bottom - r} V${base} Z`;
}

/** An element's width, kept as it changes. */
function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => setWidth(el.clientWidth);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

/** The peak of the weekly limit used each week, with a dot per five-hour window that ran out. */
export function LimitBars({ weeks }: { weeks: Week[] }) {
  const [measure, width] = useWidth();
  const H = TRIO_H;
  const n = Math.max(weeks.length, 1);
  const top = 14;
  const base = H - 2;
  const y = (v: number) => base - (base - top) * (Math.min(v, 110) / 100);
  const bw = width / n;
  return (
    <div ref={measure} style={{ position: "absolute", inset: 0 }}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden>
          <line x1={0} x2={width} y1={y(100)} y2={y(100)} strokeDasharray="2 3" style={{ stroke: "var(--muted)" }} />
          {weeks.map((w, i) => {
            const x = bw * i + 3;
            const bwid = bw - 6;
            const from = w.peak == null ? base : y(w.peak);
            const d = w.peak != null ? bar(x, base, bwid, base - y(w.peak)) : null;
            return (
              <g key={w.start}>
                {d && <path d={d} style={{ fill: w.peak! >= 85 ? "var(--amber)" : mix("background", "blue", 0.7) }} />}
                {Array.from({ length: Math.min(w.hits, 6) }, (_, k) => (
                  <circle key={k} cx={x + bwid / 2} cy={from - (6 + k * 5)} r={1.7} style={{ fill: "var(--text)" }} />
                ))}
              </g>
            );
          })}
          <line x1={0} x2={width} y1={base + 0.5} y2={base + 0.5} style={{ stroke: "var(--border)" }} />
        </svg>
      )}
    </div>
  );
}

/** Lines added above the axis, removed below, by week. */
export function DiffBars({ weeks }: { weeks: Week[] }) {
  const [measure, width] = useWidth();
  const H = TRIO_H;
  const n = Math.max(weeks.length, 1);
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.adds, w.dels)));
  const mid = H * 0.58;
  const up = mid - 2;
  const down = H - mid - 2;
  const bw = width / n;
  return (
    <div ref={measure} style={{ position: "absolute", inset: 0 }}>
      {width > 0 && (
        <svg width={width} height={H} aria-hidden>
          {weeks.map((w, i) => {
            const x = bw * i + 3;
            const bwid = bw - 6;
            const add = bar(x, mid - 1, bwid, up * (w.adds / max));
            const del = bar(x, mid + 1, bwid, Math.min(down * (w.dels / max), down), true);
            return (
              <g key={w.start}>
                {add && <path d={add} style={{ fill: "var(--green)" }} />}
                {del && <path d={del} style={{ fill: "var(--red)" }} />}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

export const weekTip = (w: Week) => `Week of ${monthName(parseDate(w.start))} ${parseDate(w.start).getDate()}`;
