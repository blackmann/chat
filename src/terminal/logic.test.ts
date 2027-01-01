import { describe, expect, it } from "vitest";
import { ANSI_DARK, findColors, findLabel, keyAction, mix, opensLink, paste, rowHeight, smartCase, theme, toHex, trimUrl, URL_PATTERN } from "./logic";

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe("terminal", () => {
  it("grows rows with the font, never under 20px", () => {
    expect(rowHeight(12)).toBe(20);
    expect(rowHeight(13)).toBe(22);
    expect(rowHeight(18)).toBe(30);
  });

  it("pastes bracketed without escapes, else with Return for line breaks", () => {
    expect(paste("a\x1b[201~b\nc", true)).toBe("\x1b[200~a[201~b\nc\x1b[201~");
    expect(paste("one\r\ntwo\nthree", false)).toBe("one\rtwo\rthree");
  });

  it("trims what a sentence put after a URL", () => {
    expect(trimUrl("https://a.dev/x.")).toBe("https://a.dev/x");
    expect(trimUrl("https://a.dev/x),")).toBe("https://a.dev/x");
    expect(trimUrl("https://en.wikipedia.org/wiki/Rust_(language)")).toBe("https://en.wikipedia.org/wiki/Rust_(language)");
    expect(URL_PATTERN.exec("see <ssh://git@host/repo> now")?.[0]).toBe("ssh://git@host/repo");
  });

  it("counts matches as the find bar did", () => {
    expect(findLabel("", -1, 0)).toBe("");
    expect(findLabel("x", -1, 0)).toBe("No matches");
    expect(findLabel("x", 2, 7)).toBe("3 of 7");
    expect(findLabel("x", -1, 7)).toBe("7 found");
    expect(smartCase("error")).toBe(false);
    expect(smartCase("Error")).toBe(true);
  });

  it("draws with the One palette and opaque find tints", () => {
    const colors = { dark: true, code: "#abb2bf", background: "#24272d", selected: "#3a3e47", amber: "#e5c07b" };
    expect(theme(colors)).toMatchObject({ foreground: "#abb2bf", background: "#24272d", cursor: "#abb2bf", cursorAccent: "#24272d", red: ANSI_DARK[1], brightWhite: "#ffffff" });
    expect(mix("#ffffff", "#000000", 0.5)).toBe("#808080");
    expect(findColors(colors).activeMatchBackground).toMatch(/^#[0-9a-f]{6}$/);
    expect(toHex("rgb(36, 39, 45)")).toBe("#24272d");
    expect(toHex("rgba(36, 39, 45, 0.5)")).toBe("#24272d");
  });

  it("sends keys on the Mac", () => {
    expect(keyAction(key("c", { metaKey: true }), true)).toBe("copy");
    expect(keyAction(key("v", { metaKey: true }), true)).toBe("paste");
    expect(keyAction(key("f", { metaKey: true }), true)).toBe("find");
    expect(keyAction(key("g", { metaKey: true }), true)).toBe("find-next");
    expect(keyAction(key("G", { metaKey: true, shiftKey: true }), true)).toBe("find-previous");
    expect(keyAction(key("k", { metaKey: true }), true)).toBe("app");
    expect(keyAction(key("K", { ctrlKey: true, shiftKey: true }), true)).toBe("app");
    expect(keyAction(key("c", { ctrlKey: true }), true)).toBe("default");
    expect(keyAction(key("Tab"), true)).toBe("shell");
    expect(keyAction(key("Tab", { shiftKey: true }), true)).toBe("shell");
    expect(keyAction(key("Tab", { ctrlKey: true }), true)).toBe("app");
    expect(opensLink({ metaKey: true, ctrlKey: false }, true)).toBe(true);
    expect(opensLink({ metaKey: false, ctrlKey: true }, true)).toBe(false);
  });

  it("gives Ctrl and a letter to the shell elsewhere", () => {
    expect(keyAction(key("c", { ctrlKey: true }), false)).toBe("shell");
    expect(keyAction(key("w", { ctrlKey: true }), false)).toBe("shell");
    expect(keyAction(key("C", { ctrlKey: true, shiftKey: true }), false)).toBe("copy");
    expect(keyAction(key("V", { ctrlKey: true, shiftKey: true }), false)).toBe("paste");
    expect(keyAction(key("F", { ctrlKey: true, shiftKey: true }), false)).toBe("find");
    expect(keyAction(key("K", { ctrlKey: true, shiftKey: true }), false)).toBe("app");
    expect(keyAction(key("T", { ctrlKey: true, shiftKey: true }), false)).toBe("app");
    expect(keyAction(key(",", { ctrlKey: true }), false)).toBe("app");
    expect(keyAction(key("[", { ctrlKey: true }), false)).toBe("default");
    expect(keyAction(key("Tab", { shiftKey: true }), false)).toBe("shell");
    expect(opensLink({ metaKey: false, ctrlKey: true }, false)).toBe(true);
  });
});
