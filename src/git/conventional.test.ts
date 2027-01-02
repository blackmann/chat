import { expect, test } from "vitest";
import { conventional } from "./conventional";

test("splits a conventional subject into its tag and the rest", () => {
  expect(conventional("fix(timeline): prevent layout loop")).toEqual({ tag: "fix(timeline)", tone: "fix", rest: "prevent layout loop" });
  expect(conventional("feat: add captures: routines")).toEqual({ tag: "feat", tone: "feat", rest: "add captures: routines" });
  expect(conventional("refactor(core)!: drop it")).toEqual({ tag: "refactor(core)!", tone: "breaking", rest: "drop it" });
  expect(conventional("chore: tidy")?.tone).toBe("other");
});

test("leaves other subjects whole", () => {
  for (const s of ["Merge branch 'main'", "note: not a type", "fix the rail: again", "feat:", "feat(rail) no colon"]) expect(conventional(s), s).toBe(null);
});
