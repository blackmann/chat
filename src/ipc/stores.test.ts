import { describe, expect, it } from "vitest";
import { applyPatch, Store } from "./stores";
import type { ThreadMeta } from "./types";

const meta = { id: 1, title: "t" } as ThreadMeta;

describe("applyPatch", () => {
  it("replaces changed blocks and cuts to the new length", () => {
    const view = { meta, blocks: [{ Text: "a" }, { Text: "b" }, { Notice: "c" }] };
    const next = applyPatch(view, { id: 1, seq: 2, meta: null, blocks: [{ index: 1, block: { Text: "bb" } }], len: 2 });
    expect(next.blocks).toEqual([{ Text: "a" }, { Text: "bb" }]);
    expect(next.meta).toBe(meta);
    expect(view.blocks).toHaveLength(3);
  });

  it("grows with new blocks and takes new details", () => {
    const view = { meta, blocks: [] };
    const other = { ...meta, title: "u" };
    const next = applyPatch(view, { id: 1, seq: 3, meta: other, blocks: [{ index: 0, block: { Thought: "x" } }], len: 1 });
    expect(next.blocks).toEqual([{ Thought: "x" }]);
    expect(next.meta.title).toBe("u");
  });
});

describe("Store", () => {
  it("starts with its first subscriber and stops with its last", () => {
    let running = 0;
    const store = new Store(0, () => {
      running++;
      return () => running--;
    });
    const a = store.subscribe(() => {});
    const b = store.subscribe(() => {});
    expect(running).toBe(1);
    a();
    expect(running).toBe(1);
    b();
    expect(running).toBe(0);
  });
});
