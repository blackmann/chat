import { describe, expect, it } from "vitest";
import { easeOut, fixFrame, fixGlyphs, fixTiming, heading, lead, rollInGlyphs, rollInOffset, rollMs, shakeAt } from "./pin";

describe("the PIN card", () => {
  it("centres a PIN among the eight slots", () => {
    expect(lead(4)).toBe(2);
    expect(lead(5)).toBe(1);
    expect(lead(6)).toBe(1);
    expect(lead(8)).toBe(0);
  });

  it("rolls each digit in from a slash through the same fillers", () => {
    const a = rollInGlyphs(3, "2748", 1);
    expect(a[0]).toEqual(["/", "quiet"]);
    expect(a.length).toBe(1 + 7 + 1);
    expect(a[a.length - 1]).toEqual(["7", "text"]);
    expect(rollInGlyphs(3, "2748", 1)).toEqual(a);
    expect(a.slice(1, -1).every(([g]) => /^\d$/.test(g))).toBe(true);
    expect(rollInGlyphs(4, "2748", 1)).not.toEqual(a);
  });

  it("lands each reel on time, later digits later", () => {
    expect(rollMs(0)).toBe(420);
    expect(rollMs(3)).toBe(690);
    expect(rollInOffset(9, 1, 0)).toBe(0);
    expect(rollInOffset(9, 1, rollMs(1))).toBe(8);
    expect(rollInOffset(9, 1, 10_000)).toBe(8);
    expect(easeOut(0.5)).toBeCloseTo(0.9375);
  });

  it("counts a wrong digit up to the right one, at least three steps", () => {
    const g = fixGlyphs("3", "5");
    expect(g[0]).toEqual(["3", "red"]);
    expect(g.length - 1).toBe(12);
    expect(g[g.length - 1][0]).toBe("5");
    expect(fixGlyphs("9", "4").length - 1).toBe(5);
    const { total, delay } = fixTiming(2, 5);
    expect(delay).toBe(590);
    expect(fixFrame(2, 5, 0)).toEqual({ offset: 0, tint: 0.18 });
    const end = fixFrame(2, 5, total);
    expect(end.offset).toBe(5);
    expect(end.tint).toBe(0);
  });

  it("shakes and settles", () => {
    expect(shakeAt(0)).toBe(0);
    expect(Math.abs(shakeAt(1))).toBeLessThan(1e-9);
    expect(Math.abs(shakeAt(0.1))).toBeGreaterThan(3);
  });

  it("titles each phase", () => {
    expect(heading({ kind: "offered" }, 5)).toEqual(["Memorize", "5-digit PIN"]);
    expect(heading({ kind: "waiting", turns_left: 2 }, 5)).toEqual(["Memorize", "hidden"]);
    expect(heading({ kind: "recall", tries: 0 }, 5)).toEqual(["Enter PIN", "type the digits"]);
    expect(heading({ kind: "done", solved: false }, 5)).toEqual(["Missed", "streak reset"]);
  });
});
