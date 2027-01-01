import { describe, expect, it } from "vitest";
import { ago, fmtDuration, fmtHours, fmtMoney, fmtTokens, hourName, niceStep, plural, spendAt, tilde } from "./format";

describe("dashboard formatting", () => {
  it("shortens token counts as dashboard.rs did", () => {
    expect(fmtTokens(0)).toBe("0");
    expect(fmtTokens(999)).toBe("999");
    expect(fmtTokens(1_000)).toBe("1k");
    expect(fmtTokens(1_250)).toBe("1.3k");
    expect(fmtTokens(12_345)).toBe("12k");
    expect(fmtTokens(3_000_000)).toBe("3M");
    expect(fmtTokens(2_450_000)).toBe("2.5M");
    expect(fmtTokens(1_200_000_000)).toBe("1.2B");
  });

  it("writes money with its symbol, whole at a hundred and over", () => {
    expect(fmtMoney(2.75, "USD")).toBe("$2.75");
    expect(fmtMoney(3, "USD")).toBe("$3");
    expect(fmtMoney(123.4, "EUR")).toBe("€123");
    expect(fmtMoney(0.5, "GBP")).toBe("£0.50");
    expect(fmtMoney(1.5, "JPY")).toBe("1.50 JPY");
  });

  it("writes durations and hours", () => {
    expect(fmtDuration(42_000)).toBe("42s");
    expect(fmtDuration(125_000)).toBe("2m 5s");
    expect(fmtDuration(3_723_000)).toBe("1h 2m");
    expect(fmtHours(30 * 60_000)).toBe("30m");
    expect(fmtHours(90 * 60_000)).toBe("1.5h");
    expect(fmtHours(12 * 3_600_000)).toBe("12h");
    expect(plural(1, "turn")).toBe("1 turn");
    expect(plural(3, "thread")).toBe("3 threads");
    expect(hourName(0)).toBe("12a");
    expect(hourName(13)).toBe("1p");
  });

  it("says how long ago", () => {
    const now = 100 * 86_400_000;
    expect(ago(now, now)).toBe("today");
    expect(ago(now - 86_400_000, now)).toBe("yesterday");
    expect(ago(now - 5 * 86_400_000, now)).toBe("5d ago");
    expect(ago(now - 21 * 86_400_000, now)).toBe("3w ago");
  });

  it("picks round axis steps", () => {
    expect(niceStep(0)).toBe(0.25);
    expect(niceStep(10)).toBe(2.5);
    expect(niceStep(37)).toBe(10);
    expect(niceStep(180)).toBe(50);
  });

  it("projects spend at the pace so far, as stats.rs's tests do", () => {
    // Kept only from the 20th: the pace is over the three days since.
    const spend = { this: [...Array(19).fill(0), 2, 2.5, 2.75], from: 19, last: null, days: 30, month: "November", last_month: "October" };
    expect(spendAt(spend, 21)).toBe(2.75);
    expect(spendAt(spend, 22)).toBeCloseTo(2.75 + 2.75 / 3);
    expect(spendAt(spend, 29)).toBeCloseTo(2.75 + (2.75 / 3) * 8);
    expect(spendAt(spend, 30)).toBeNull();
  });

  it("shortens home", () => {
    expect(tilde("/Users/me/code/chat", "/Users/me")).toBe("~/code/chat");
    expect(tilde("/Users/meg/x", "/Users/me")).toBe("/Users/meg/x");
  });
});
