import { describe, expect, it } from "vitest";
import { parseLink } from "../markdown";
import { linkAction, needsFile, type LinkFile } from "./links";

const file = (path: string, is = true, lines: [number, number] | null = null): LinkFile => ({ path, lines, exists: true, file: is });
const act = (href: string, f: LinkFile | null = null, secondary = false) => linkAction(href, parseLink(href), f, secondary);

describe("link clicks", () => {
  it("send the web to the browser and app links into the app", () => {
    expect(act("https://example.com")).toEqual({ kind: "external", url: "https://example.com" });
    expect(act("chat://thread/42")).toEqual({ kind: "thread", row: 42 });
    expect(act("chat://canvas/landing")).toEqual({ kind: "canvas", folder: "landing" });
  });
  it("open files at their lines, folders and ⌘-clicks in Finder", () => {
    expect(act("src/a.rs:12", file("/p/src/a.rs", true, [12, 12]))).toEqual({ kind: "open", path: "/p/src/a.rs", lines: [12, 12] });
    expect(act("src/a.rs", file("/p/src/a.rs"), true)).toEqual({ kind: "reveal", path: "/p/src/a.rs" });
    expect(act("src/", file("/p/src", false))).toEqual({ kind: "reveal", path: "/p/src" });
  });
  it("hand other schemes to their apps, and ignore what's nowhere", () => {
    expect(act("zed://file/x")).toEqual({ kind: "external", url: "zed://file/x" });
    expect(act("src/missing.rs", { path: "/p/src/missing.rs", lines: null, exists: false, file: false })).toEqual({ kind: "none" });
  });
  it("ask the backend only about paths", () => {
    expect(needsFile(parseLink("src/a.rs:3"))).toBe(true);
    expect(needsFile(parseLink("README.md:3"))).toBe(true);
    expect(needsFile(parseLink("https://x.y"))).toBe(false);
  });
});
