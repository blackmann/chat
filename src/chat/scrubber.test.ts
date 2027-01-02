import { expect, test } from "vitest";
import type { Block } from "../ipc";
import { excerpt, sentRows } from "./scrubber";

test("only what the person sent is marked, by its row", () => {
  const user = (text: string, from: unknown = "Person") => ({ User: { text, at: null, from } }) as Block;
  const blocks = [user("one"), { Thought: "hm" }, { Text: "reply" }, user("results", "Chat"), user("two")] as Block[];
  const rows = [0, 2, 3, 4].map((index) => ({ kind: "block" as const, index }));
  expect(sentRows(rows, blocks)).toEqual([{ row: 0, text: "one", at: null }, { row: 3, text: "two", at: null }]);
});

test("a preview reads as plain text", () => {
  expect(excerpt("Fix **this** in [main\\_a.rs](<chip:icons/file.svg|@src/main_a.rs>),\n\nsee [docs](https://a.b/c) `x`")).toBe("Fix this in main_a.rs, see docs x");
  expect(excerpt("> quoted\n> more\n\nmake it blue")).toBe("make it blue");
  expect(excerpt("> only quoted")).toBe("only quoted");
  expect(excerpt("## Plan\n```rust\nlet a = b[0];\n```")).toBe("Plan let a = b[0];");
  expect([...excerpt("é ".repeat(300))].length).toBeLessThanOrEqual(181);
});
