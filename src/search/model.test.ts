import { describe, expect, it } from "vitest";
import { byteToUtf16, comparePaths, insertSorted, layout, matchRange, replacedText, segments, statusText, step, type FoundFile } from "./model";
import { candidate, rankFiles } from "./files";

const file = (root: number, path: string, numbers: [number, boolean][]): FoundFile => ({
  root,
  path,
  count: numbers.filter(([, m]) => m).length,
  lines: numbers.map(([number, hit]) => ({ number, text: `line ${number}`, matches: hit ? [[0, 4]] : [], first: hit ? [0, 4] : null })),
});

describe("results", () => {
  it("sort by folder, then path by its parts", () => {
    const a = file(0, "/p/src/b.rs", []);
    const b = file(0, "/p/src/a/z.rs", []);
    const c = file(1, "/q/a.rs", []);
    const d = file(0, "/p/src-x.rs", []);
    expect(insertSorted([], [c, a, d, b]).map((f) => f.path)).toEqual(["/p/src/a/z.rs", "/p/src/b.rs", "/p/src-x.rs", "/q/a.rs"]);
    expect(comparePaths("/a/b", "/a-b")).toBeLessThan(0);
  });

  it("group lines under their file, with a gap between excerpts and folded files closed", () => {
    const one = file(0, "/p/a.rs", [[0, false], [1, true], [2, false], [9, true]]);
    const two = file(0, "/p/b.rs", [[3, true]]);
    const rows = layout([one, two], new Set());
    expect(rows.map((r) => r.kind)).toEqual(["header", "line", "line", "line", "gap", "line", "header", "line"]);
    expect(layout([one, two], new Set(["/p/a.rs"])).map((r) => r.kind)).toEqual(["header", "header", "line"]);
  });

  it("step through match lines, wrapping", () => {
    const results = [file(0, "/p/a.rs", [[0, false], [1, true], [5, true]]), file(0, "/p/b.rs", [[2, true]])];
    const first = step(results, null, true)!;
    expect(first).toEqual({ path: "/p/a.rs", number: 1 });
    const second = step(results, first, true)!;
    expect(second).toEqual({ path: "/p/a.rs", number: 5 });
    expect(step(results, step(results, second, true), true)).toEqual(first);
    expect(step(results, first, false)).toEqual({ path: "/p/b.rs", number: 2 });
    expect(step([], null, true)).toBeNull();
  });

  it("say how many, and what Replace All did", () => {
    expect(statusText(1, 1, false)).toBe("1 result in 1 file");
    expect(statusText(10000, 12, true)).toBe("Showing the first 10000 results in 12 files — narrow the search to see the rest");
    expect(replacedText(1, 1, 0, null)).toEqual({ title: "Replaced 1 match in 1 file", detail: null });
    expect(replacedText(3, 2, 1, null).detail).toBe("1 file with unsaved edits left as they were.");
    expect(replacedText(3, 2, 0, "a.rs: denied").detail).toBe("Couldn't write a.rs: denied");
  });
});

describe("offsets", () => {
  it("turn the backend's bytes into characters", () => {
    expect(byteToUtf16("é😀 hit", 7)).toBe(4);
    expect(matchRange("one\r\nlet é = hit;\n", 1, [9, 12])).toEqual({ from: 13, to: 16 });
    expect(matchRange("one", 4, [0, 1])).toBeNull();
  });

  it("cut a line at syntax spans and matches", () => {
    const segs = segments(10, [[0, 3, "tok-keyword"]], [[2, 5]]);
    expect(segs).toEqual([
      { from: 0, to: 2, cls: "tok-keyword", hit: false },
      { from: 2, to: 3, cls: "tok-keyword", hit: true },
      { from: 3, to: 5, cls: null, hit: true },
      { from: 5, to: 10, cls: null, hit: false },
    ]);
  });
});

describe("files", () => {
  const files = ["src/main.rs", "src/workspace/main_view.rs", "README.md", "crates/core/src/lsp/mod.rs", "src/app/main.tsx"].map((rel) => candidate(`/p/${rel}`, rel));

  it("rank names over folders, shallow first", () => {
    expect(rankFiles(files, "main").map((f) => f.detail + "/" + f.label)).toEqual(["src/main.rs", "src/app/main.tsx", "src/workspace/main_view.rs"]);
    expect(rankFiles(files, "lsp mod")[0].label).toBe("mod.rs");
    expect(rankFiles(files, "zzz")).toEqual([]);
  });

  it("split a path into its name and folder", () => {
    expect(candidate("/p/README.md", "README.md")).toMatchObject({ label: "README.md", detail: "", depth: 0, base: 0 });
    expect(candidate("/p/a/b.rs", "a/b.rs")).toMatchObject({ label: "b.rs", detail: "a", depth: 1, base: 2 });
  });
});
