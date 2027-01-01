import { describe, expect, it } from "vitest";
import { prepare, rank, score, type Candidate } from "./fuzzy";

const file = (rel: string): Candidate => {
  const at = rel.lastIndexOf("/");
  return { label: rel.slice(at + 1), detail: at < 0 ? "" : rel.slice(0, at), sent: `@${rel}`, path: `/p/${rel}`, kind: "file" };
};
const items = prepare([
  file("src/workspace/mentions.rs"),
  file("src/main.rs"),
  file("crates/core/src/model.rs"),
  file("README.md"),
  { label: "src", detail: "", sent: "@src", path: "/p/src", kind: "dir" },
  { label: "main", detail: "src/main.rs:3", sent: "`main` (@src/main.rs:3)", path: "/p/src/main.rs", kind: "fn" },
]);
const labels = (query: string) => rank(items, query).map((c) => `${c.kind}:${c.detail ? c.detail + "/" : ""}${c.label}`);

describe("fuzzy ranking", () => {
  it("needs every character, in order", () => {
    expect(score("mr", items[1])).not.toBeNull();
    expect(score("rsm", items[1])).toBeNull();
  });
  it("prefers the start of the file name, then files over symbols", () => {
    expect(labels("main")[0]).toBe("file:src/main.rs");
    expect(labels("main")[1]).toBe("fn:src/main.rs:3/main");
    expect(labels("men")[0]).toBe("file:src/workspace/mentions.rs");
  });
  it("scores runs and word starts up", () => {
    const [mentions] = items;
    // `ment` runs on from the name's start; `mtns` is scattered.
    expect(score("ment", mentions)!).toBeGreaterThan(score("mtns", mentions)!);
  });
  it("lists what's nearest the top with no query, folders first, no symbols", () => {
    expect(labels("")).toEqual(["dir:src", "file:README.md", "file:src/main.rs", "file:src/workspace/mentions.rs", "file:crates/core/src/model.rs"]);
  });
});
