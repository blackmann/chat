import { describe, expect, it } from "vitest";
import { commentFromReference } from "../markdown";
import { asSpan, commentChip, quoteChip, sentComments, type Span } from "./quotes";

describe("comment chips", () => {
  it("quote how the selection starts", () => {
    const chip = quoteChip("The quick brown fox jumps over the lazy dog\nand more");
    expect(chip.label).toBe("\u201cThe quick brown fox jumps ov…\u201d");
    expect(chip.sent).toBe("\n\n> The quick brown fox jumps over the lazy dog\n> and more\n\n");
  });
  it("carry the comment and its span in the reference, as the old app wrote it", () => {
    const span: Span = [[[3, 0], 4], [[3, 1], 10]];
    const chip = commentChip(quoteChip("hello <world> & 100%"), "hello <world> & 100%", " Make it louder ", span);
    expect(chip.sent.endsWith("\n\nMake it louder\n\n")).toBe(true);
    expect(chip.reference).not.toMatch(/[<>&\n\\]/);
    const back = commentFromReference(chip.reference)!;
    expect(back).toEqual({ about: "hello <world> & 100%", text: "Make it louder", span });
    expect(asSpan(back.span)).toEqual(span);
    const message = `See [x](<chip:app-icons/message.svg|${chip.reference}>) ok`;
    expect(sentComments(message).map((c) => c.text)).toEqual(["Make it louder"]);
  });
  it("read the GPUI app's references", () => {
    // mention.rs's Comment::reference for {about:"a b", text:"c", span:[[[1,0],2],[[1,0],5]]}.
    const old = 'comment:{"about":"a b","text":"c","span":[[[1,0],2],[[1,0],5]]}'.replace(/[[\]]/g, (c) => (c === "[" ? "%5B" : "%5D"));
    expect(asSpan(commentFromReference(old)!.span)).toEqual([[[1, 0], 2], [[1, 0], 5]]);
  });
});
