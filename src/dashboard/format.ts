// Words and numbers, as dashboard.rs wrote them.
import type { Spend, Unit } from "./types";

export function fmtTokens(n: number): string {
  // Rust's {:.1} rounds half to even on the binary value; toFixed matches it closely enough.
  const one = (v: number, suffix: string) => `${v.toFixed(1)}${suffix}`.replace(`.0${suffix}`, suffix);
  if (n >= 1e9) return one(n / 1e9, "B");
  if (n >= 1e6) return one(n / 1e6, "M");
  if (n >= 10_000) return `${Math.round(n / 1e3)}k`;
  if (n >= 1_000) return one(n / 1e3, "k");
  return String(n);
}

export function fmtMoney(v: number, currency: string): string {
  const amount = v >= 100 || v === Math.round(v) ? v.toFixed(0) : v.toFixed(2);
  switch (currency) {
    case "USD":
      return `$${amount}`;
    case "EUR":
      return `€${amount}`;
    case "GBP":
      return `£${amount}`;
    default:
      return `${amount} ${currency}`;
  }
}

export function fmtDuration(ms: number): string {
  const s = Math.trunc(ms / 1000);
  if (s >= 3600) return `${Math.trunc(s / 3600)}h ${Math.trunc((s % 3600) / 60)}m`;
  if (s >= 60) return `${Math.trunc(s / 60)}m ${s % 60}s`;
  return `${s}s`;
}

export function fmtHours(ms: number): string {
  const h = ms / 3_600_000;
  if (h >= 10) return `${h.toFixed(0)}h`;
  if (h >= 1) return `${h.toFixed(1)}h`;
  return `${Math.trunc(ms / 60_000)}m`;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A count in `unit`: tokens shortened, turns whole. */
export const amount = (unit: Unit, n: number) => (unit === "tokens" ? fmtTokens(n) : String(n));

export function ago(ms: number, now = Date.now()): string {
  const days = Math.trunc((now - ms) / 86_400_000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 14) return `${days}d ago`;
  return `${Math.trunc(days / 7)}w ago`;
}

/** A round step for an axis that reaches `top` in about four steps. */
export function niceStep(top: number): number {
  const raw = Math.max(top / 4, 0.25);
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw)));
  return [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((s) => s >= raw) ?? 10 * magnitude;
}

/** The running total on a day (0-based): spent so far, or projected at the
 *  pace so far for days still to come (stats.rs's Spend::at). */
export function spendAt(spend: Spend, day: number): number | null {
  if (day < spend.this.length) return spend.this[day];
  const soFar = spend.this[spend.this.length - 1];
  if (soFar == null) return null;
  const pace = soFar / Math.max(1, spend.this.length - spend.from);
  return day < spend.days ? soFar + pace * (day + 1 - spend.this.length) : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "2026-11-22" as a local date. */
export function parseDate(d: string): Date {
  const [y, m, day] = d.split("-").map(Number);
  return new Date(y, m - 1, day);
}
/** chrono's formats the dashboard uses: %b %-d, %a, %b %-d, %b %-d, %Y, %a, %b %-d, %Y, %b. */
export const monthDay = (d: Date) => `${MONTHS[d.getMonth()]} ${d.getDate()}`;
export const weekdayMonthDay = (d: Date) => `${WEEKDAYS[d.getDay()]}, ${monthDay(d)}`;
export const monthDayYear = (d: Date) => `${monthDay(d)}, ${d.getFullYear()}`;
export const fullDate = (d: Date) => `${weekdayMonthDay(d)}, ${d.getFullYear()}`;
export const monthName = (d: Date) => MONTHS[d.getMonth()];

/** An hour of the day, short: 12a, 6a, 12p. */
export const hourName = (h: number) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? "a" : "p"}`;

/** Home shortened to ~, as model.rs's tilde did. */
export function tilde(path: string, home: string | null): string {
  return home && (path === home || path.startsWith(`${home}/`)) ? `~${path.slice(home.length)}` : path;
}
