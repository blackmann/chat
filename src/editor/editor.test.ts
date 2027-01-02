import { describe, expect, it } from "vitest";
import { diffRows, diffSpan, diffText, hunkMarks, lineHunks, lineMarks, splitLines } from "./diff";
import { highlightLines } from "./highlight";
import { languageFor, languageName, loadLanguage } from "./languages";
import { outline } from "./outline";
import { ago, expandTabs, hardTabs, hoverParts, indentStep, occurrences, wordAt } from "./text";

describe("indentation", () => {
  it("takes hard tabs when most indented lines start with one", () => {
    expect(hardTabs("fn a() {\n\tx();\n\ty();\n}")).toBe(true);
    expect(hardTabs("fn a() {\n    x();\n\ty();\n}")).toBe(false);
    expect(hardTabs("no indentation")).toBe(false);
    // Only the first 50 indented lines count.
    expect(hardTabs(`${"\tx\n".repeat(50)}${"  y\n".repeat(100)}`)).toBe(true);
  });

  it("finds the indent step and expands tabs", () => {
    expect(indentStep(["fn a() {", "  if x {", "    y();", "", "    z();", "  }", "}"])).toBe(2);
    expect(indentStep(["a", "    b"])).toBe(4);
    expect(indentStep([])).toBe(4);
    expect(expandTabs("\tx", 4)).toBe("    x");
    expect(expandTabs("ab\tc", 4)).toBe("ab  c");
    expect(expandTabs("\t\tx", 2)).toBe("    x");
  });
});

describe("words", () => {
  it("picks the word under the pointer", () => {
    const line = "let total = sum_of(items);";
    expect(wordAt(line, 6)).toEqual({ from: 4, to: 9 });
    expect(wordAt(line, 14)).toEqual({ from: 12, to: 18 });
    expect(wordAt(line, 3)).toBeNull();
    expect(wordAt(line, line.length)).toBeNull();
    expect(wordAt("x = 42;", 4)).toBeNull();
    expect(wordAt("const $el = café;", 7)).toEqual({ from: 6, to: 9 });
    expect(wordAt("const $el = café;", 13)).toEqual({ from: 12, to: 16 });
  });

  it("matches whole words only", () => {
    expect(occurrences("item items item_count (item)", "item")).toEqual([
      { from: 0, to: 4 },
      { from: 23, to: 27 },
    ]);
    expect(occurrences("abc", "")).toEqual([]);
  });
});

describe("hover cards", () => {
  it("cut a hover into stacked pieces", () => {
    const hover = "\n```rust\ndemo::util\n```\n\n```rust\npub fn twice(x: i32) -> i32\n```\n\n---\n\nDoubles a number.\n\nSee `half`.";
    expect(hoverParts(hover)).toEqual([
      { kind: "code", lang: "rust", text: "demo::util" },
      { kind: "code", lang: "rust", text: "pub fn twice(x: i32) -> i32" },
      { kind: "text", text: "Doubles a number.\n\nSee `half`." },
    ]);
    expect(hoverParts("a\n---\nb\n```\n```\n  \n")).toEqual([
      { kind: "text", text: "a" },
      { kind: "text", text: "b" },
    ]);
  });

  it("say how long ago", () => {
    expect(ago(30)).toBe("1 min ago");
    expect(ago(7200)).toBe("2 hr ago");
    expect(ago(86400 * 1.5)).toBe("yesterday");
    expect(ago(86400 * 11)).toBe("11 days ago");
    expect(ago(86400 * 400)).toBe("1 yr ago");
  });
});

describe("diffs", () => {
  it("number both sides of a diff", () => {
    const model = diffRows("a\nb\nc\n", "a\nB\nc\nd\n")!;
    expect(model.rows.map((r) => [r.kind, r.old, r.new, r.text])).toEqual([
      ["hunk", null, null, "@@ -1,3 +1,4 @@"],
      ["context", 1, 1, "a"],
      ["del", 2, null, "b"],
      ["add", null, 2, "B"],
      ["context", 3, 3, "c"],
      ["add", null, 4, "d"],
    ]);
    expect(model.bars).toEqual([null, null, "replaced", "replaced", null, "added"]);
    expect([model.adds, model.dels]).toEqual([2, 1]);
  });

  it("make snippets and spans of picked rows", () => {
    const rows = diffRows("a\nb\nc\n", "a\nB\nc\n")!.rows;
    expect(diffText(rows.slice(1))).toBe(" a\n-b\n+B\n c");
    expect(diffSpan(rows.slice(2, 4))).toEqual({ from: 2, to: 2 });
    expect(diffSpan(rows.slice(2, 3))).toEqual({ from: 2, to: 2 });
  });

  it("split far-apart changes into hunks with three lines of context", () => {
    const old = Array.from({ length: 30 }, (_, n) => `${n + 1}`).join("\n") + "\n";
    const now = old.replace("\n2\n", "\ntwo\n").replace("\n20\n", "\ntwenty\n");
    const model = diffRows(old, now)!;
    const headers = model.rows.filter((r) => r.kind === "hunk").map((r) => r.text);
    expect(headers).toEqual(["@@ -1,5 +1,5 @@", "@@ -17,7 +17,7 @@"]);
    // Close changes share a hunk.
    const near = diffRows(old, old.replace("\n2\n", "\ntwo\n").replace("\n8\n", "\neight\n"))!;
    expect(near.rows.filter((r) => r.kind === "hunk")).toHaveLength(1);
    expect(diffRows("same\n", "same\n")!.rows).toEqual([]);
    expect(diffRows("", "new\n")!.rows[0].text).toBe("@@ -1,0 +1,1 @@");
  });

  it("mark added, modified and removed lines against HEAD", () => {
    expect(lineMarks("a\nb\nc\nd\n", "a\nB\nc\nnew\n")).toEqual([null, "modified", null, "modified"]);
    expect(lineMarks("a\nb\nc\n", "a\nc\n")).toEqual([null, "removed-above"]);
    expect(lineMarks("a\nb\n", "a\n")).toEqual(["removed-below"]);
    expect(lineMarks("a\n", "a\nb\n")).toEqual([null, "added"]);
  });

  it("keep the lines each change replaced", () => {
    expect(lineHunks("a\nb\nc\nd\n", "a\nB\nc\nnew\n")).toEqual([
      { old: { from: 1, to: 2 }, new: { from: 1, to: 2 } },
      { old: { from: 3, to: 4 }, new: { from: 3, to: 4 } },
    ]);
    const [removed] = lineHunks("a\nb\nc\n", "a\nc\n");
    expect(removed).toEqual({ old: { from: 1, to: 2 }, new: { from: 1, to: 1 } });
    expect(hunkMarks(removed, 1, 2) && !hunkMarks(removed, 0, 2)).toBe(true);
    const [end] = lineHunks("a\nb\n", "a\n");
    expect(hunkMarks(end, 0, 1)).toBe(true);
    expect(splitLines("a\r\nb\n")).toEqual(["a", "b"]);
  });
});

describe("languages", () => {
  it("pick grammars by file name and fence tag", () => {
    const cases: [string, string | null][] = [
      ["src/main.rs", "Rust"],
      ["App.TSX", "TSX"],
      ["index.ts", "TypeScript"],
      ["Makefile", "Makefile"],
      ["py", "Python"],
      ["rust", "Rust"],
      ["notes.txt", null],
      ["infra/main.tf", "HCL"],
      ["prod.tfvars", "HCL"],
      ["prisma/schema.prisma", "Prisma"],
      ["CMakeLists.txt", "CMake"],
      ["build.zig", "Zig"],
      ["lib/app.ex", "Elixir"],
      ["schema.graphql", "GraphQL"],
      ["page.astro", "HTML"],
      ["tsconfig.jsonc", "JSON"],
      ["console", "Shell"],
      ["deploy.sh", "Shell"],
      ["Cargo.toml", "TOML"],
      ["config.yml", "YAML"],
      ["README.md", "Markdown"],
      ["x.patch", "diff"],
      ["Dockerfile", "Dockerfile"],
    ];
    for (const [name, language] of cases) expect([name, languageName(name)]).toEqual([name, language]);
  });

  it("colour code by line, within each line", async () => {
    const support = await loadLanguage(languageFor("rust")!);
    const text = "fn main() {\n    let x = \"hi\"; /* a\n b */ x\n}";
    const lines = highlightLines(text, support.language);
    const texts = text.split("\n");
    expect(lines).toHaveLength(4);
    const classOf = (n: number, word: string) => {
      const at = texts[n].indexOf(word);
      return lines[n].find(([from, to]) => from <= at && at + word.length <= to)?.[2];
    };
    expect(classOf(0, "fn")).toBe("sx-keyword");
    expect(classOf(1, '"hi"')).toBe("sx-string");
    expect(classOf(2, "b */")).toBe("sx-comment");
    for (let n = 0; n < 4; n++) expect(lines[n].every(([, to]) => to <= texts[n].length)).toBe(true);
  });

  it("colour Prisma and Terraform with the extra grammars", async () => {
    const prisma = await loadLanguage(languageFor("schema.prisma")!);
    const [line] = highlightLines('  id Int @id @default(autoincrement()) // key', prisma.language);
    const classes = new Set(line.map(([, , c]) => c));
    expect(classes.has("sx-attribute") && classes.has("sx-comment") && classes.has("sx-type")).toBe(true);
    const hcl = await loadLanguage(languageFor("main.tf")!);
    const [first] = highlightLines('resource "aws_instance" "web" {', hcl.language);
    expect(first[0]).toEqual([0, 8, "sx-keyword"]);
  });
});

describe("selection outlines", () => {
  const box = (left: number, top: number, right: number) => ({ left, top, right, bottom: top + 14 });

  it("draws touching lines as one shape, filling their line height", () => {
    const shapes = outline([box(40, 3, 90), box(0, 23, 60)], 20, 4);
    expect(shapes).toHaveLength(1);
    expect(shapes[0].box).toEqual({ left: 0, top: 0, right: 90, bottom: 40 });
    // Eight corners, two of them turning inward.
    expect(shapes[0].path.match(/Q/g)).toHaveLength(8);
  });

  it("drops the corners between lines of one width", () => {
    expect(outline([box(0, 3, 60), box(0, 23, 60)], 20, 4)[0].path.match(/Q/g)).toHaveLength(4);
  });

  it("keeps lines apart that don't touch", () => {
    // The second starts left of the first and ends before it; the third is past a block.
    expect(outline([box(80, 3, 90), box(0, 23, 60), box(0, 63, 60)], 20, 4)).toHaveLength(3);
    expect(outline([], 20, 4)).toEqual([]);
  });
});
