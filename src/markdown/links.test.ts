import { describe, expect, it } from "vitest";
import { canvasLink, filePath, isPath, parseChip, parseLink, pathSpans, percentDecode, spacedPath, threadLink } from "./links";
import { bracketSpacedPaths, columnWidths, endsInOpenFence, fenceMarkup, htmlAlign, htmlImages, normalize, parse, stripTags } from "./parse";
import type { Tokens } from "marked";

const found = (s: string) => pathSpans(s).map(([a, b]) => s.slice(a, b));

describe("path spans", () => {
  it("finds paths in prose, as md.rs did", () => {
    expect(found("Video: output/review-recordings/eng-1165/scan-to-admit.webm (about 35s).")).toEqual(["output/review-recordings/eng-1165/scan-to-admit.webm"]);
    expect(found("see (src/x.rs:12), ~/Downloads/a.png and /Users/me/notes.")).toEqual(["src/x.rs:12", "~/Downloads/a.png", "/Users/me/notes"]);
    expect(found("and/or, km/h, 1.2/3.4, https://x.dev/a.rs, Cargo.toml, /")).toEqual([]);
  });
  it("keeps line suffixes and relative forms", () => {
    expect(found("at ./out/a.webm and ../b/c.ts:1:2 or src/a.rs:12-20")).toEqual(["./out/a.webm", "../b/c.ts:1:2", "src/a.rs:12-20"]);
    expect(isPath("a//b.rs")).toBe(false);
    expect(isPath("src/noext")).toBe(false);
    expect(isPath("./noext")).toBe(true);
  });
  it("reports UTF-16 offsets", () => {
    const s = "héllo 🎉 src/a.ts";
    const [[a, b]] = pathSpans(s);
    expect(s.slice(a, b)).toBe("src/a.ts");
  });
  it("finds spaced paths in code spans only when absolute", () => {
    expect(spacedPath(" /Users/me/Library/Application Support/x.jpg ")).toBe("/Users/me/Library/Application Support/x.jpg");
    expect(spacedPath("git add src/a.rs")).toBeNull();
    expect(spacedPath("/usr/bin/env")).toBeNull();
  });
});

describe("links", () => {
  it("reads app links", () => {
    expect(threadLink("chat://thread/12")).toBe(12);
    expect(threadLink("chat://thread/12/")).toBe(12);
    expect(threadLink("chat://files/a")).toBeNull();
    expect(canvasLink("chat://canvas/recipes/")).toBe("recipes");
    expect(canvasLink("chat://canvas/")).toBeNull();
    expect(parseLink("chat://thread/376")).toEqual({ kind: "thread", id: 376 });
    expect(parseLink("chat://canvas/recipes")).toEqual({ kind: "canvas", folder: "recipes" });
  });
  it("tells web links and other apps' schemes apart", () => {
    expect(parseLink("https://x.dev/a")).toEqual({ kind: "web", url: "https://x.dev/a" });
    expect(parseLink("mailto:a@b.c")).toEqual({ kind: "web", url: "mailto:a@b.c" });
    expect(parseLink("vscode://file/a")).toEqual({ kind: "scheme", url: "vscode://file/a" });
  });
  it("reads file links with lines", () => {
    expect(parseLink("src/x.rs")).toEqual({ kind: "file", path: "src/x.rs" });
    expect(parseLink("src/x.rs:12")).toEqual({ kind: "file", path: "src/x.rs", lines: { start: 12, end: 12 } });
    expect(parseLink("src/x.rs:12:3")).toEqual({ kind: "file", path: "src/x.rs", lines: { start: 12, end: 12 }, column: 3 });
    expect(parseLink("src/x.rs:12-20")).toEqual({ kind: "file", path: "src/x.rs", lines: { start: 12, end: 20 } });
    expect(parseLink("src/x.rs#L12-L20")).toEqual({ kind: "file", path: "src/x.rs", lines: { start: 12, end: 20 } });
    expect(parseLink("src/x.rs#L7")).toEqual({ kind: "file", path: "src/x.rs", lines: { start: 7, end: 7 } });
    expect(parseLink("file:///tmp/a%20b.txt")).toEqual({ kind: "file", path: "/tmp/a b.txt" });
    expect(parseLink("file:///C:/x/y.ts")).toEqual({ kind: "file", path: "C:/x/y.ts" });
    expect(parseLink("~/Downloads/a.png")).toEqual({ kind: "file", path: "~/Downloads/a.png" });
    expect(parseLink("/a/b.txt?raw=1")).toEqual({ kind: "file", path: "/a/b.txt" });
  });
  it("keeps a name that itself ends in digits when it exists", () => {
    expect(filePath("notes:12", (p) => p === "notes:12")).toEqual({ path: "notes:12" });
    expect(filePath("20:30")).toEqual({ path: "20", lines: { start: 30, end: 30 } });
  });
  it("decodes percent escapes as UTF-8", () => {
    expect(percentDecode("a%20b%C3%A9")).toBe("a bé");
    expect(percentDecode("100%")).toBe("100%");
    expect(percentDecode("%FF")).toBe("%FF");
  });
});

describe("chips", () => {
  it("reads a file chip", () => {
    const chip = parseChip("chip:app-icons/file-code.svg|@src/my file.rs")!;
    expect(chip).toMatchObject({ icon: "app-icons/file-code.svg", glyph: "file-code", reference: "@src/my file.rs" });
    expect(chip.image).toBeUndefined();
  });
  it("reads a chip's picture from its icon, escaped", () => {
    const chip = parseChip("chip:app-icons/image.svg#/tmp/a b%7Cc%23d%25e%26f.png|Annotation 2 on button.cta — Make this bigger")!;
    expect(chip.image).toBe("/tmp/a b|c#d%e&f.png");
    expect(chip.note).toBe("Make this bigger");
  });
  it("finds an old chip's picture from its path", () => {
    expect(parseChip("chip:app-icons/image.svg|@/tmp/shot.png")!.image).toBe("/tmp/shot.png");
    expect(parseChip("chip:app-icons/file.svg|@src/a.rs")!.image).toBeUndefined();
  });
  it("reads a comment riding in a chip", () => {
    const json = JSON.stringify({ about: "the quote", text: "what was said", span: [[0, 1], [0, 5]] });
    const escaped = [...new TextEncoder().encode(json)].map((b) => (/[A-Za-z0-9 \-_.,:;!?'"(){}=+*/#@$^~|]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : `%${b.toString(16).toUpperCase().padStart(2, "0")}`)).join("");
    const chip = parseChip(`chip:app-icons/message.svg|comment:${escaped}`)!;
    expect(chip.comment).toMatchObject({ about: "the quote", text: "what was said" });
    expect(parseLink(`chip:x|@a`).kind).toBe("chip");
  });
  it("lexes chip links whole", () => {
    const { blocks } = parse("see [my file.rs](<chip:app-icons/file-code.svg|@src/my file.rs>) now", true);
    const link = (blocks[0].token as Tokens.Paragraph).tokens.find((t) => t.type === "link") as Tokens.Link;
    expect(link.href).toBe("chip:app-icons/file-code.svg|@src/my file.rs");
  });
});

describe("parsing", () => {
  it("notices open fences", () => {
    expect(endsInOpenFence("plain")).toBe(false);
    expect(endsInOpenFence("text\n```rust\nfn main")).toBe(true);
    expect(endsInOpenFence("```rust\nfn main() {}\n```\nafter")).toBe(false);
    expect(endsInOpenFence("````\n```\nstill code")).toBe(true);
    expect(endsInOpenFence("~~~\n```\n")).toBe(true);
    expect(endsInOpenFence("```\na\n```js")).toBe(true);
    const { blocks } = parse("hi\n\n```ts\nlet a", true);
    expect(blocks.at(-1)!.open).toBe(true);
    expect(parse("```ts\nlet a\n```", true).blocks[0].open).toBeUndefined();
  });
  it("fences pasted markup", () => {
    const svg = 'switch to\n<svg viewBox="0 0 18 18">\n  <line x1="1"></line>\n</svg> thanks\n\n```\n<svg></svg>\n```';
    expect(fenceMarkup(svg)).toBe('switch to\n\n```html\n<svg viewBox="0 0 18 18">\n  <line x1="1"></line>\n</svg>\n```\nthanks\n\n```\n<svg></svg>\n```');
    expect(fenceMarkup("x\n\n<svg><g/></svg>\n")).toBe("x\n\n\n```html\n<svg><g/></svg>\n```\n");
    expect(fenceMarkup('<path d="M0 0"/>')).toBe('\n```html\n<path d="M0 0"/>\n```\n');
    for (const text of ["<details>\n<summary>More</summary>\nhi\n</details>", "<b>bold</b> text", "<svg unclosed", "a < b", "no markup"]) expect(fenceMarkup(text)).toBe(text);
  });
  it("brackets spaced local link targets", () => {
    expect(bracketSpacedPaths("![a](/tmp/a b.png) [w](https://x y)")).toBe("![a](</tmp/a b.png>) [w](https://x y)");
    expect(bracketSpacedPaths("```\n[a](/x y)\n```")).toBe("```\n[a](/x y)\n```");
  });
  it("hides front matter and footnotes", () => {
    expect(normalize("---\ntitle: x\n---\n# Hi")).toBe("# Hi");
    const { blocks } = parse("a[^1] b\n\n[^1]: the note\n    more", false);
    expect(blocks.length).toBe(1);
    expect((blocks[0].token as Tokens.Paragraph).tokens.map((t) => t.type)).toEqual(["text", "footnoteReference", "text"]);
  });
  it("gives each block its source offsets", () => {
    const text = "# A\n\npara\n\n- x\n- y\n";
    const { blocks, source } = parse(text, true);
    expect(blocks.map((b) => [b.index, source.slice(b.start, b.end).trim()])).toEqual([
      [0, "# A"],
      [1, "para"],
      [2, "- x\n- y"],
    ]);
  });
  it("reads img tags and alignment", () => {
    const html = `<p align="center"><img data-src="no.png" src="assets/logo.png" alt='Logo' width=200><IMG SRC=a.svg /></p>`;
    expect(htmlImages(html)).toEqual([
      { src: "assets/logo.png", alt: "Logo", sizing: { width: 200 } },
      { src: "a.svg", alt: "", sizing: {} },
    ]);
    expect(htmlImages(`<img src="a.png" width="50%" height="40px">`)[0].sizing).toEqual({ width: "50%", height: 40 });
    expect(htmlAlign(html)).toBe("center");
    expect(htmlAlign('<div style="text-align: right">x</div>')).toBe("right");
    expect(htmlAlign("<details>x</details>")).toBe("left");
    expect(stripTags("<details><summary>More</summary> info</details>")).toBe("More info");
  });
  it("weighs table columns by their longest cells", () => {
    const { blocks } = parse("| a | b |\n|---|---|\n| short | a much longer cell that goes on |\n", false);
    const widths = columnWidths(blocks[0].token as Tokens.Table);
    expect(widths[0]).toBeCloseTo(6 / 37);
    expect(widths.reduce((a, b) => a + b)).toBeCloseTo(1);
  });
  it("lexes 50k characters quickly", () => {
    const text = Array.from({ length: 500 }, (_, i) => `Paragraph ${i} with **bold** and \`code\` and src/a${i}.ts:${i}. Lorem ipsum dolor sit amet, consectetur adipiscing.`).join("\n\n");
    expect(text.length).toBeGreaterThan(50_000);
    const started = performance.now();
    parse(text, true);
    expect(performance.now() - started).toBeLessThan(250);
  });
});
