import { describe, expect, it } from "vitest";
import {
  chipDraft,
  chipGlyph,
  codeBlock,
  commandEnd,
  commandMatches,
  commandPrefix,
  commentChip,
  commentReference,
  concat,
  fileLinesChip,
  fillCommand,
  fromClip,
  iconPath,
  mention,
  nextWord,
  OBJ,
  pathChip,
  plain,
  prevWord,
  queryAt,
  quoteChip,
  renderAs,
  slice,
  toClip,
  trimmed,
  type Chip,
} from "./doc";
import { commentFromReference, parseChip } from "../markdown/links";

const chip = (label: string, sent: string): Chip => ({ label, sent, reference: sent, icon: "icons/file.svg", image: null });

describe("drafts", () => {
  it("writes chips out three ways, as compose.rs", () => {
    const draft = trimmed({ text: `  fix ${OBJ} and ${OBJ} \n`, chips: [chip("main.rs", "@src/main.rs"), chip("a_b.rs", "@a_b.rs")] });
    expect(renderAs(draft, "names")).toBe("fix main.rs and a_b.rs");
    expect(renderAs(draft, "paths")).toBe("fix @src/main.rs and @a_b.rs");
    expect(renderAs(draft, "chips")).toBe("fix [main.rs](<chip:icons/file.svg|@src/main.rs>) and [a\\_b.rs](<chip:icons/file.svg|@a_b.rs>)");
  });
  it("carries a chip's picture in its icon, as the transcript reads it", () => {
    const shown = renderAs({ text: OBJ, chips: [{ ...chip("a", "@/tmp/a#b.png"), image: "/tmp/a#b.png" }] }, "chips");
    expect(shown).toBe("[a](<chip:icons/file.svg#/tmp/a%23b.png|@/tmp/a#b.png>)");
    expect(parseChip(shown.slice(5, -2))?.image).toBe("/tmp/a#b.png");
  });
  it("slices and trims keep their chips", () => {
    const d = concat(plain("  one "), chipDraft(chip("a", "a")), plain(" two "), chipDraft(chip("b", "b"), "  "));
    const t = trimmed(d);
    expect(t.chips.map((c) => c.label)).toEqual(["a", "b"]);
    expect(t.text.startsWith("one") && t.text.endsWith(OBJ)).toBe(true);
    expect(slice(d, d.text.indexOf("two"), d.text.length).chips.map((c) => c.label)).toEqual(["b"]);
  });
  it("won't let pasted text forge chips", () => {
    expect(plain(`a${OBJ}b\r\nc`)).toEqual({ text: "ab\nc", chips: [] });
  });
});

describe("words", () => {
  it("steps over runs of one kind, a chip being one", () => {
    const t = "foo.bar  baz";
    expect(prevWord(t, 12)).toBe(9);
    expect(prevWord(t, 9)).toBe(4);
    expect(nextWord(t, 0)).toBe(3);
    expect(nextWord(t, 3)).toBe(4);
    expect(nextWord(t, 7)).toBe(12);
    const c = `ab${OBJ}cd`;
    expect(nextWord(c, 2)).toBe(3);
    expect(prevWord(c, 3)).toBe(2);
    expect(prevWord(c, 2)).toBe(0);
  });
});

describe("menus", () => {
  it("finds the @query being typed", () => {
    expect(queryAt("look at @src/ma", 15)).toEqual({ at: 8, query: "src/ma" });
    expect(queryAt("@", 1)).toEqual({ at: 0, query: "" });
    expect(queryAt("mail me@host", 12)).toBeNull();
    expect(queryAt("@done and more", 14)).toBeNull();
    expect(queryAt(`${OBJ}@x`, 3)).toEqual({ at: 1, query: "x" });
  });
  it("checks a command's prefix at the start and the caret", () => {
    expect(commandPrefix("/", 1)).toBe("");
    expect(commandPrefix("/compact argument", 3)).toBe("co");
    expect(commandPrefix("hello /co", 9)).toBeNull();
    expect(commandPrefix("/compact argument", 17)).toBeNull();
  });
  it("offers the app's commands unless the agent has its own", () => {
    expect(commandMatches("p", [["plan", "Plan it"]]).map(([n]) => n)).toEqual(["prototype", "plan"]);
    expect(commandMatches("", [["prototype", "theirs"]])).toEqual([["prototype", "theirs"]]);
  });
  it("fills a command, keeping the separator", () => {
    expect(fillCommand("/pro", "prototype")).toEqual({ to: 4, insert: "/prototype " });
    expect(fillCommand("/pro\nbrief", "prototype")).toEqual({ to: 5, insert: "/prototype\n" });
  });
  it("tints only a known command", () => {
    expect(commandEnd("/prototype a login", ["prototype"])).toBe(10);
    expect(commandEnd("/prototypes", ["prototype"])).toBeNull();
    expect(commandEnd("hi /prototype", ["prototype"])).toBeNull();
  });
});

describe("the clipboard", () => {
  it("round-trips chips, with the agent's text as the plain copy", () => {
    const part = concat(plain("see "), chipDraft({ ...chip("a.png", "@/x/a.png"), image: "/x/a.png" }, " now"));
    const { plain: text, json } = toClip(part);
    expect(text).toBe("see @/x/a.png now");
    expect(fromClip(json)).toEqual(part);
  });
  it("turns away clips that don't add up", () => {
    expect(fromClip(JSON.stringify({ text: `${OBJ}${OBJ}`, chips: [chip("a", "a")] }))).toBeNull();
    expect(fromClip("not json")).toBeNull();
    expect(fromClip(null)).toBeNull();
  });
});

describe("chips", () => {
  it("sends a project file by its path, a stranger whole", () => {
    const m = pathChip("/project/src/main.rs", "/project");
    expect([m.label, m.sent]).toEqual(["main.rs", "@src/main.rs"]);
    expect(m.icon).toBe("app-icons/file-code.svg");
    expect(pathChip("/tmp/example.txt", "/project").sent).toBe("@/tmp/example.txt");
    expect(pathChip("/p/hero.png", "/p").image).toBe("/p/hero.png");
    expect(pathChip("/p/src", "/p", true).icon).toBe("icons/folder.svg");
  });
  it("names icons as icons.rs did, and reads them back", () => {
    expect(iconPath("branch")).toBe("app-icons/git-branch.svg");
    expect(chipGlyph("app-icons/git-branch.svg")).toBe("branch");
    expect(chipGlyph("icons/folder.svg")).toBe("folder");
    expect(chipGlyph("app-icons/unheard-of.svg")).toBe("file");
  });
  it("fences code longer than the backticks inside", () => {
    expect(codeBlock("rs", "let a = 1;\n")).toBe("```rs\nlet a = 1;\n```");
    expect(codeBlock("md", "```\nx\n```")).toBe("````md\n```\nx\n```\n````");
  });
  it("sends file lines as a reference and the code", () => {
    const m = fileLinesChip("/p/src/a.rs", "/p", 3, 4, "x\ny");
    expect(m.label).toBe("a.rs:3-4");
    expect(m.reference).toBe("@src/a.rs:3-4");
    expect(m.sent).toBe("\n\n@src/a.rs:3-4\n```rs\nx\ny\n```\n\n");
  });
  it("quotes keep their lines", () => {
    const m = quoteChip("first line\n\nsecond");
    expect(m.label).toBe("“first line…”");
    expect(m.sent).toBe("\n\n> first line\n>\n> second\n\n");
  });
  it("a comment survives being sent, as the transcript reads it", () => {
    const tricky = "Use `a < b` & \\escape\n“that” [here] > there — 100%\nok";
    const span = [[[3, 1], 4], [[3, 2], 9]];
    const c = commentChip(quoteChip("the eyes <go> to the message & then"), "the eyes <go> to the message & then", tricky, span);
    const shown = renderAs({ text: `${OBJ} and more`, chips: [c] }, "chips");
    const href = shown.slice(shown.indexOf("(<") + 2, shown.indexOf(">)"));
    const read = parseChip(href)!;
    expect(read.comment?.text).toBe(tricky.trim());
    expect(read.comment?.about).toBe("the eyes <go> to the message & then");
    expect(read.comment?.span).toEqual(span);
    expect(renderAs({ text: OBJ, chips: [c] }, "paths")).toContain("> the eyes <go> to the message & then");
    expect(commentFromReference(commentReference({ about: "a", text: "b" }))).toEqual({ about: "a", text: "b" });
    expect(commentReference({ about: "ü", text: "" })).toBe('comment:{"about":"%C3%BC","text":""}');
  });
  it("keeps a mention's sent text as its reference", () => {
    expect(mention("x", "@x", "icons/file.svg")).toEqual({ label: "x", sent: "@x", reference: "@x", icon: "icons/file.svg", image: null });
  });
});
