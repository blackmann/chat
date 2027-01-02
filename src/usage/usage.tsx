// The rail's limit item and the usage widget it opens (chrome.rs's
// limit_item, usage.rs). The battery fills with how much of the agent's
// shortest live window is used, or of whichever has run out. The widget shows the
// weekly limit as a bar across the week, split into pills, and the
// five-hour one as a wedge on a clock face, so how much is used reads
// against how much time has gone.
import { useEffect, useId, useRef, useState } from "react";
import { useLimits, type LimitView } from "../ipc";
import { Icon, Popover, Tooltip } from "../ui";
import "./usage.css";

const WIDTH = 176;
const PAD = 8;
/** The clock fills the popover's width inside its padding. */
const CLOCK = WIDTH - PAD * 2;
const BAR = 16;
/** The clock's strokes and marks were drawn for a 236px face; they scale with it. */
const DRAWN_FOR = 236;
const WEEK = 7 * 24 * 3600;
const FIVE_HOURS = 5 * 3600;
/** How often the open widget redraws, so the hands and the bar's "now" keep up. */
const TICK = 30_000;
const TAU = Math.PI * 2;

export const rank = (l: LimitView) => (l.window === "five_hour" ? 0 : l.window.startsWith("seven_day") ? 1 : 2);

/** The agent's windows that haven't reset, by name. */
export function liveLimits(all: LimitView[], now = Date.now() / 1000): LimitView[] {
  return all.filter((l) => l.resets_at == null || l.resets_at > now);
}

/** What the battery shows: a rejected window first, else the shortest. */
export function batteryLimit(live: LimitView[]): LimitView | null {
  return [...live].sort((a, b) => Number(a.status !== "rejected") - Number(b.status !== "rejected") || rank(a) - rank(b))[0] ?? null;
}

const time = (at: Date) => at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** The rail item: a battery filled by the share used, with the figure in it; the tooltip says the rest. */
export function LimitBattery({ agent }: { agent: number | null | undefined }) {
  const limits = useLimits();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [, redraw] = useState(0);
  // While open, the hands and the bar's "now" keep up.
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => redraw((n) => n + 1), TICK);
    return () => clearInterval(t);
  }, [open]);
  const live = liveLimits(limits.find((a) => a.agent === agent)?.limits ?? []);
  const limit = batteryLimit(live);
  if (!limit) return null;
  const rejected = limit.status === "rejected";
  const tint = rejected ? "var(--red)" : limit.status === "warning" ? "var(--amber)" : "var(--muted)";
  const used = limit.used != null ? `${Math.round(limit.used)}%` : null;
  let tip = limit.long_name + (rejected ? " reached" : used ? ` · ${used} used` : "");
  if (limit.resets_at) {
    const at = new Date(limit.resets_at * 1000);
    const today = at.toDateString() === new Date().toDateString();
    tip += ` · resets ${today ? time(at) : `${at.toLocaleDateString("en-US", { weekday: "short" })} ${time(at)}`}`;
  }
  const share = rejected ? 1 : Math.min(1, Math.max(0, (limit.used ?? 0) / 100));
  const five = live.find((l) => l.window === "five_hour") ?? null;
  const week = live.find((l) => l.window === "seven_day") ?? null;
  const battery = (
    <button
      ref={button}
      type="button"
      className="usage-battery"
      data-open={open || undefined}
      aria-label={tip}
      aria-expanded={open}
      style={{ color: tint }}
      onClick={() => setOpen(!open)}
    >
      <span className="usage-battery-body">
        {share > 0.005 && <span className="usage-battery-fill" style={{ width: `${share * 100}%` }} />}
        {/* The figure goes without its % sign, which wouldn't fit; the label has it. */}
        {rejected ? <Icon name="triangle-alert" size={8} /> : limit.used != null ? <span className="usage-battery-figure">{Math.round(limit.used)}</span> : <Icon name="gauge" size={8} />}
      </span>
      <span className="usage-battery-tip" />
    </button>
  );
  return (
    <>
      <Tooltip content={tip} side="right" disabled={open}>
        {battery}
      </Tooltip>
      <Popover open={open && (!!five || !!week)} anchor={button.current} onClose={() => setOpen(false)} side="right" align="end" gap={6}>
        <UsagePopover five={five} week={week} />
      </Popover>
    </>
  );
}

const pct = (l: LimitView) => (l.used != null ? `${Math.round(l.used)}%` : "—");
const fill = (l: LimitView) => (l.status === "rejected" ? "var(--fill-red)" : l.status === "warning" ? "var(--fill-amber)" : "var(--fill-blue)");

/** The widget: the week's bar above the five-hour clock, either alone when it's all there is. */
export function UsagePopover({ five, week, now = Date.now() / 1000 }: { five: LimitView | null; week: LimitView | null; now?: number }) {
  return (
    <div className="usage-popover" data-testid="usage-popover" style={{ width: WIDTH }}>
      {week && <WeekSection limit={week} now={now} />}
      {five && <FiveSection limit={five} now={now} divided={!!week} />}
    </div>
  );
}

function WeekSection({ limit, now }: { limit: LimitView; now: number }) {
  const used = (limit.used ?? 0) / 100;
  const resets = limit.resets_at ?? now + WEEK;
  const start = resets - WEEK;
  const gone = Math.min(1, Math.max(0, (now - start) / WEEK));
  const color = limit.status === "rejected" ? "var(--red)" : limit.status === "warning" ? "var(--amber)" : "var(--text)";
  const date = (at: number) => new Date(at * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return (
    <div className="usage-section">
      <div className="usage-head">
        <span>{limit.short_name}</span>
        <span className="usage-pct" style={{ color }}>
          {pct(limit)}
        </span>
      </div>
      <div className="usage-bar" style={{ height: BAR }}>
        <WeekBar used={used} />
        {/* Now, against the week: ahead of it means usage is outpacing time. */}
        <div className="usage-now" style={{ left: `${gone * 100}%`, height: BAR + 4 }} />
      </div>
      <div className="usage-dates">
        <span>{date(start)}</span>
        <span>{date(resets)}</span>
      </div>
    </div>
  );
}

/** The weekly bar's used part blends from blue into amber, then red at the cap. */
const RAMP = [0, 0.6, 0.85, 1];
const STOPS = ["var(--fill-blue)", "var(--fill-blue)", "var(--fill-amber)", "var(--fill-red)"];
/** The week's bar is split into rounded pills, three a day (eight hours each). */
export const PIECES = 21;
const PIECE_GAP = 2;

/** The ramp's colour `t` of the way along the week, as a CSS colour. */
export function rampAt(t: number): string {
  t = Math.min(1, Math.max(0, t));
  let i = RAMP.findIndex((stop, n) => n > 0 && t <= stop);
  if (i < 0) i = RAMP.length - 1;
  const span = RAMP[i] - RAMP[i - 1];
  const k = span > 0 ? (t - RAMP[i - 1]) / span : 0;
  return `color-mix(in srgb, ${STOPS[i]} ${Math.round(k * 100)}%, ${STOPS[i - 1]})`;
}

/** How much of each pill's share of the limit is used, 0–1. */
export const pieceFill = (used: number, i: number) => Math.min(1, Math.max(0, Math.min(1, Math.max(0, used)) * PIECES - i));

function WeekBar({ used }: { used: number }) {
  return (
    <div className="usage-pieces" style={{ gap: PIECE_GAP }}>
      {Array.from({ length: PIECES }, (_, i) => {
        const filled = pieceFill(used, i);
        const from = rampAt(i / PIECES);
        const to = rampAt((i + filled) / PIECES);
        return (
          <div key={i} className="usage-piece">
            {filled > 0 && (
              <div
                className="usage-piece-fill"
                style={{ width: `${filled * 100}%`, background: `linear-gradient(90deg, ${from}, ${to})`, borderTopRightRadius: filled >= 1 ? undefined : 0, borderBottomRightRadius: filled >= 1 ? undefined : 0 }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A point `r` out from the centre, `a` radians clockwise from twelve. */
const onDial = (a: number, r: number) => [Math.sin(a) * r, -Math.cos(a) * r] as const;
/** Where the hour hand points at `t`, on a twelve-hour dial. */
const dialAngle = (t: Date) => (((t.getHours() % 12) + t.getMinutes() / 60 + t.getSeconds() / 3600) / 12) * TAU;

/** A pie slice from `a0` to `a1`, clockwise, about `c`. */
function sector(c: number, r: number, a0: number, a1: number): string {
  const [x0, y0] = onDial(a0, r);
  const [x1, y1] = onDial(a1, r);
  return `M${c},${c} L${c + x0},${c + y0} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${c + x1},${c + y1} Z`;
}

function FiveSection({ limit, now, divided }: { limit: LimitView; now: number; divided: boolean }) {
  const used = Math.min(1, Math.max(0, (limit.used ?? 0) / 100));
  const resets = limit.resets_at ?? now + FIVE_HOURS;
  const color = fill(limit);
  const resetAt = new Date(resets * 1000);
  const nowAt = new Date(now * 1000);
  const size = CLOCK;
  const c = size / 2;
  const k = size / DRAWN_FOR;
  const face = size / 2 - 1;
  const wedge = (face * 50) / 54;
  const at = (a: number, r: number) => {
    const [x, y] = onDial(a, r);
    return [c + x, c + y] as const;
  };
  // The window runs five hours back from its reset.
  const span = (FIVE_HOURS / (12 * 3600)) * TAU;
  const a1 = dialAngle(resetAt);
  const a0 = a1 - span;
  const aUsed = a0 + span * used;
  const minute = ((nowAt.getMinutes() + nowAt.getSeconds() / 60) / 60) * TAU;
  const line = (from: readonly [number, number], to: readonly [number, number], width: number, stroke: string, key?: number) => (
    <line key={key} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} strokeWidth={width} strokeLinecap="round" style={{ stroke }} />
  );
  const clip = `usage-clip-${useId().replace(/:/g, "")}`;
  return (
    <div className="usage-section" data-divided={divided || undefined}>
      <div className="usage-clock" style={{ width: size, height: size }}>
        <svg width={size} height={size} aria-hidden>
          <defs>
            <clipPath id={clip}>
              <path d={sector(c, wedge, aUsed, a1)} />
            </clipPath>
          </defs>
          {/* What's left: a light tint, hatched at 45°. */}
          {a1 - aUsed > 0.001 && (
            <>
              <path d={sector(c, wedge, aUsed, a1)} style={{ fill: color, fillOpacity: 0.1 }} />
              <g clipPath={`url(#${clip})`}>
                {Array.from({ length: Math.ceil((wedge * 4) / (5 * k * Math.SQRT2)) + 2 }, (_, n) => {
                  // 5 apart, square to the lines, as usage.rs spaced them.
                  const off = -wedge * 2 + n * 5 * k * Math.SQRT2;
                  return <line key={n} x1={c + off - size} y1={c + size} x2={c + off + size} y2={c - size} strokeWidth={1.1 * k} style={{ stroke: color, strokeOpacity: 0.55 }} />;
                })}
              </g>
            </>
          )}
          {/* What's used: solid. */}
          {aUsed - a0 > 0.001 && <path d={sector(c, wedge, a0, aUsed)} style={{ fill: color, fillOpacity: 0.9 }} />}
          <circle cx={c} cy={c} r={face - 0.75 * k} fill="none" strokeWidth={1.5 * k} style={{ stroke: "var(--popover-border)" }} />
          {Array.from({ length: 12 }, (_, i) => {
            const a = (i / 12) * TAU;
            const major = i % 3 === 0;
            return line(at(a, face - (major ? 11 : 6) * k), at(a, face), (major ? 2 : 1.2) * k, major ? "var(--muted)" : "var(--quiet)", i);
          })}
          {/* The reset, in red. */}
          {line(at(a1, 15 * k), at(a1, face + 4 * k), 2 * k, "var(--red)")}
          {/* The hands, at the time now. */}
          {line([c, c], at(dialAngle(nowAt), face * 0.52), 3.5 * k, "var(--text)")}
          {line([c, c], at(minute, face * 0.74), 2.5 * k, "var(--text)")}
          <circle cx={c} cy={c} r={4.3 * k} style={{ fill: "var(--text)" }} />
          <circle cx={c} cy={c} r={1.8 * k} style={{ fill: "var(--popover)" }} />
        </svg>
        {(
          [
            [0, "12"],
            [3, "3"],
            [6, "6"],
            [9, "9"],
          ] as const
        ).map(([h, n]) => {
          const [x, y] = onDial((h / 12) * TAU, size / 2 - size * 0.117);
          return (
            <div key={h} className="usage-numeral" style={{ left: size / 2 + x - 10, top: size / 2 + y - 7 }}>
              {n}
            </div>
          );
        })}
      </div>
      <div className="usage-legend">
        <div>
          <div className="usage-legend-name">
            <i style={{ width: 8, height: 8, borderRadius: 2, background: color }} />
            Used
          </div>
          <div className="usage-legend-value" style={{ paddingLeft: 13 }}>
            {pct(limit)}
          </div>
        </div>
        <div style={{ alignItems: "flex-end" }}>
          <div className="usage-legend-name">
            <i style={{ width: 8, height: 2, background: "var(--red)" }} />
            Resets
          </div>
          <div className="usage-legend-value">{time(resetAt)}</div>
        </div>
      </div>
    </div>
  );
}
