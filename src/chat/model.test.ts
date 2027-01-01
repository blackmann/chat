import { describe, expect, it } from "vitest";
import type { Block, ToolKind, ToolStatus } from "../ipc";
import { activityRuns, activitySummary, clock, countLines, duration, findAll, outputImages, outputTail, rowPlan, shownTasks, taskStatus, thoughtLines } from "./model";

const tool = (kind: ToolKind, status: ToolStatus, file?: string): Block => ({
  Tool: { id: "", title: "t", kind, status, diffs: [], output: "", locations: file ? [file] : [] },
});

describe("folding activity", () => {
  const blocks: Block[] = [{ Text: "Looking" }, { Thought: "Planning" }, tool("Read", "Done"), { Text: "Found it" }, tool("Execute", "Done")];
  const shut = (_start: number) => false;
  const plan = (live: boolean, mode: "hidden" | "summary" | "visible", open = shut) =>
    rowPlan(blocks, live, mode, open).map((r) => (r.kind === "block" ? r.index : `s${r.start}-${r.end}`));

  it("folds runs once something follows, keeping the live one open", () => {
    expect(plan(true, "summary")).toEqual([0, "s1-3", 3, 4]);
    expect(plan(false, "summary")).toEqual([0, "s1-3", 3, "s4-5"]);
  });
  it("shows an opened run below its line", () => {
    expect(plan(false, "summary", (s) => s === 1)).toEqual([0, "s1-3", 1, 2, 3, "s4-5"]);
  });
  it("hides or shows everything", () => {
    expect(plan(true, "hidden")).toEqual([0, 3]);
    expect(plan(false, "visible")).toHaveLength(5);
  });
  it("splits runs at prose, and keeps edits and subagents out", () => {
    expect(activityRuns([{ Thought: "a" }, tool("Read", "Done"), { Text: "b" }, tool("Execute", "Done")])).toEqual([
      [0, 2],
      [3, 4],
    ]);
    const edit: Block = { Tool: { id: "", title: "e", kind: "Edit", status: "Done", diffs: [{ path: "/a", old: "", new: "x" }], output: "", locations: [] } };
    expect(activityRuns([edit])).toEqual([]);
  });
});

describe("summaries", () => {
  it("read like a sentence", () => {
    const run = [tool("Execute", "Done"), tool("Read", "Done", "/a/b.rs"), tool("Read", "Done", "/a/c.rs"), tool("Execute", "Failed")];
    expect(activitySummary(run)).toBe("Ran 2 commands, read 2 files, 1 failed");
    expect(activitySummary(run.slice(1, 2))).toBe("Read b.rs");
    expect(activitySummary([{ Thought: "x" }])).toBe("Thought");
    expect(activitySummary([{ Thought: "x" }, tool("Read", "Done", "/a/b.rs"), tool("Execute", "Done"), tool("Execute", "Done"), tool("Execute", "Done")])).toBe(
      "Thought, read b.rs, ran 3 commands",
    );
    expect(activitySummary([tool("Search", "Done"), tool("Fetch", "Done"), tool("Other", "Done"), tool("Think", "Done")])).toBe(
      "Ran 1 search, fetched 1 page, used 1 tool, thought",
    );
  });
});

describe("times", () => {
  const now = new Date(2026, 5, 15, 14, 5);
  it("tell the time today, then yesterday, then the date", () => {
    expect(clock(new Date(2026, 5, 15, 14, 5).getTime(), now)).toBe("2:05 PM");
    expect(clock(new Date(2026, 5, 15, 0, 7).getTime(), now)).toBe("12:07 AM");
    expect(clock(new Date(2026, 5, 14, 9, 30).getTime(), now)).toBe("Yesterday 9:30 AM");
    expect(clock(new Date(2026, 2, 3, 18, 0).getTime(), now)).toBe("Mar 3 · 6:00 PM");
    expect(clock(new Date(2025, 11, 31, 12, 0).getTime(), now)).toBe("Dec 31, 2025 · 12:00 PM");
  });
  it("durations read briefly", () => {
    expect(duration(42_900)).toBe("42s");
    expect(duration(185_000)).toBe("3m 05s");
    expect(duration(4_320_000)).toBe("1h 12m");
  });
});

describe("thoughts and output", () => {
  it("ignore spacing lines", () => {
    expect(thoughtLines("Planning\n\n  Designing  \n\r\nRefining\n")).toEqual(["Planning", "Designing", "Refining"]);
    expect(thoughtLines("")).toEqual([""]);
  });
  it("draw pictures that are there, not list them", () => {
    const there = new Set(["/t/a b/one.jpg", "/t/two.png"]);
    const out = "Read /tmp/b.jpg\n\n\n![image](</t/a b/one.jpg>)\n\n![shot](/t/two.png)\n![gone](/nowhere/x.png)";
    const { text, pictures } = outputImages(out, (p) => there.has(p));
    expect(pictures).toEqual(["/t/a b/one.jpg", "/t/two.png"]);
    expect(text).toBe("Read /tmp/b.jpg\n\n![gone](/nowhere/x.png)");
    expect(outputImages("plain", () => true).text).toBe("plain");
  });
  it("keep the last lines", () => {
    const { lines, hidden } = outputTail(Array.from({ length: 250 }, (_, i) => `l${i}\tx`).join("\n"));
    expect(hidden).toBe(50);
    expect(lines[0]).toBe("l50 x");
  });
  it("count changed lines", () => {
    expect(countLines("a\nb\nc\n", "a\nB\nc\nd\n")).toEqual([2, 1]);
    expect(countLines("", "x\ny")).toEqual([2, 0]);
  });
  it("find case aside", () => {
    expect(findAll("Foo foo FOO", "foo")).toEqual([
      [0, 3],
      [4, 7],
      [8, 11],
    ]);
  });
});

describe("hand-offs", () => {
  const task = (status: "running" | "completed", created_at: number) =>
    ({ id: 1, parent: 1, child: 2, prompt: "", role: "review", status, result: null, delivery: "owed", created_at, ended_at: null }) as const;
  it("show those going and those since the person last wrote", () => {
    const blocks: Block[] = [{ User: { text: "hi", at: 100, from: "Person" } }];
    expect(shownTasks([task("running", 0), task("completed", 50), task("completed", 150)], blocks).map((t) => t.created_at)).toEqual([0, 150]);
    // A later message without a time is passed over for the last one with one.
    const untimed: Block[] = [...blocks, { User: { text: "again", at: null, from: "Person" } }];
    expect(shownTasks([task("completed", 50), task("completed", 150)], untimed).map((t) => t.created_at)).toEqual([150]);
    expect(taskStatus(task("running", 0), true)).toBe("Needs you");
    expect(taskStatus(task("completed", 0), false)).toBe("Completed");
  });
});
