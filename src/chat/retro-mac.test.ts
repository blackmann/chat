import { describe, expect, it } from "vitest";
import { Art, keyFor } from "./retro-mac";

describe("the Mac's keyboard", () => {
  it("presses a shifted character's base key and Shift", () => {
    expect(keyFor("a")).toEqual(["a", false]);
    expect(keyFor("A")).toEqual(["a", true]);
    expect(keyFor("?")).toEqual(["/", true]);
    expect(keyFor('"')).toEqual(["'", true]);
    expect(keyFor("|")).toEqual(["\\", true]);
  });
  it("presses what changed, and drops typed characters down the columns in turn", () => {
    const art = new Art();
    art.observe("draft");
    expect(art.presses).toEqual([]);
    expect(art.tips.every((t) => t === null)).toBe(true);
    art.observe("draft a");
    expect([art.tips[0], art.tips[1]]).toEqual([null, "a"]);
    expect(art.rain[1].head).toBe(0);
    art.observe("draft");
    expect(art.presses.some(([k]) => k === "\u0008")).toBe(true);
    expect(art.column).toBe(2);
  });
});
