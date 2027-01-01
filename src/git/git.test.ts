import { describe, expect, it } from "vitest";
import { conflictPieces, conflictRows } from "./conflicts";
import { initials, githubLogin, matches } from "./commits-tab";
import { discardTrashes, status, submoduleSummary, validBranchName, type Entry } from "./types";

const entry = (index: string, worktree: string): Entry => ({ path: "a", original: null, index, worktree, staged_stat: null, unstaged_stat: null, submodule: null });

describe("conflicts", () => {
  const text = "top\n<<<<<<< HEAD\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> feat\nend\n";
  it("reads blocks as core::git does, a base section passed over", () => {
    const pieces = conflictPieces(text);
    expect(pieces.map((p) => p.kind)).toEqual(["text", "block", "text"]);
    const block = pieces[1].kind === "block" ? pieces[1].block : null;
    expect(block).toMatchObject({ current: "ours\n", incoming: "theirs\n", currentName: "HEAD", incomingName: "feat" });
  });
  it("numbers rows as the file's lines, with actions above each block", () => {
    const { rows, blocks } = conflictRows(text);
    expect(blocks).toBe(1);
    expect(rows[1]).toEqual({ kind: "actions", index: 0 });
    expect(rows.filter((r) => r.kind === "marker").map((r) => r.kind === "marker" && r.note)).toEqual(["(Current Change)", null, null, "(Incoming Change)"]);
    expect(rows.at(-1)).toMatchObject({ kind: "line", number: 9, text: "end", region: "plain" });
  });
  it("leaves an unclosed block as text", () => {
    expect(conflictPieces("<<<<<<< HEAD\nx\n")).toEqual([{ kind: "text", text: "<<<<<<< HEAD\nx\n" }]);
  });
});

describe("entries and names", () => {
  it("knows what discarding sends to the Trash", () => {
    expect(discardTrashes(entry("?", "?"), false)).toBe(true);
    expect(discardTrashes(entry("A", " "), true)).toBe(true);
    expect(discardTrashes(entry("M", "M"), false)).toBe(false);
    expect(status(entry("U", "U"), true)).toBe("U");
  });
  it("validates branch names as check-ref-format", () => {
    for (const ok of ["feat/x", "a-b", "v1.2"]) expect(validBranchName(ok)).toBe(true);
    for (const bad of ["", "a b", "a..b", "-x", "x.lock", "a/.b", "x~", "@"]) expect(validBranchName(bad)).toBe(false);
  });
  it("summarises submodules", () => {
    expect(submoduleSummary({ modified: true, untracked: false, ahead: 2, behind: 0, unstaged_commit: true })).toBe("2 new commits · changes inside");
    expect(submoduleSummary({ modified: false, untracked: false, ahead: 0, behind: 0, unstaged_commit: true })).toBe("pointer moved");
  });
  it("finds GitHub logins, initials and matches", () => {
    expect(githubLogin("12345+octo-cat@users.noreply.github.com")).toBe("octo-cat");
    expect(githubLogin("a/b@users.noreply.github.com")).toBeNull();
    expect(initials("Ada King Lovelace")).toBe("AL");
    expect(initials("")).toBe("?");
    const c = { sha: "abc123", parents: [], author: "Ada", email: "ada@example.com", time: 0, subject: "Fix the Engine", refs: [{ name: "main", kind: "head" as const }] };
    for (const q of ["engine", "ada", "abc", "main", "example.com"]) expect(matches(c, q)).toBe(true);
    expect(matches(c, "123")).toBe(false);
  });
});
