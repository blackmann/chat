import { describe, expect, it } from "vitest";
import { controls, CURVE, curves, layout, TITLE_PADDING, titleInset } from "./layout";

describe("layout", () => {
  it("only the chat keeps the reading column when panels fold", () => {
    const open = layout(1440, [260, 288], [1, 1], true);
    for (const progress of [[0, 1], [0.5, 0.25], [0, 0]] as [number, number][]) {
      const chat = layout(1440, open.widths, progress, true);
      expect(chat.left + chat.insetLeft).toBeCloseTo(open.left);
      expect(chat.right + chat.rim + chat.insetRight).toBeCloseTo(open.right);
      const editor = layout(1440, open.widths, progress, false);
      expect([editor.insetLeft, editor.insetRight]).toEqual([0, 0]);
    }
  });

  it("large sidebars leave room for the editor at the smallest window", () => {
    const narrow = layout(980, [400, 480], [1, 1], false);
    expect(narrow.left).toBeGreaterThanOrEqual(200);
    expect(narrow.right).toBeGreaterThanOrEqual(240);
    expect(Math.abs(narrow.left + narrow.right - 508)).toBeLessThan(0.01);
  });

  it("the title stays over the messages when panels fold", () => {
    for (const width of [1312, 1440, 2200]) {
      const start = (progress: [number, number]) => {
        const l = layout(width, [260, 288], progress, true);
        return TITLE_PADDING + controls(l)[0] + titleInset(l);
      };
      for (const progress of [[0, 1], [0.5, 0.25], [1, 0], [0, 0]] as [number, number][]) {
        expect(Math.abs(start(progress) - start([1, 1]))).toBeLessThan(0.01);
      }
    }
  });

  it("curves grow from nothing as panels fold", () => {
    const at = (p: number) => curves(layout(1440, [260, 288], [p, p], true));
    expect(at(1)).toEqual([0, 0]);
    expect(at(0)).toEqual([CURVE, CURVE]);
    let last = [0, 0];
    for (let i = 100; i >= 0; i--) {
      const now = at(i / 100);
      expect(now[0] >= last[0] && now[1] >= last[1] && now[0] - last[0] < 3 && now[1] - last[1] < 3).toBe(true);
      last = now;
    }
  });
});
