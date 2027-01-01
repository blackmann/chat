import { describe, expect, it } from "vitest";
import { badge, boltTint, bytes, statusLine } from "./status";
import { goBack, goForward, jump, navigation, setNavigationHost, type Spot } from "./navigation";
import type { ServerView } from "./ipc";

const server = (status: ServerView["status"], more: Partial<ServerView> = {}): ServerView => ({
  id: 1,
  name: "rust-analyzer",
  command: "rust-analyzer",
  root: "/p",
  folder: "p",
  status,
  busy: null,
  memory: null,
  note: null,
  hint: "rustup component add rust-analyzer",
  managed: false,
  log: "k",
  documents: [],
  ...more,
});

describe("status", () => {
  it("reads in the header as the old badge did", () => {
    expect(badge(server({ kind: "ready" }))).toEqual({ text: "rust-analyzer", warn: false, tooltip: "rust-analyzer is running in /p" });
    expect(badge(server({ kind: "ready" }, { busy: "Indexing 40%" })).text).toBe("rust-analyzer · Indexing 40%");
    expect(badge(server({ kind: "not_found" }))).toEqual({ text: "rust-analyzer not found", warn: true, tooltip: "Install it to go to definitions here: rustup component add rust-analyzer" });
    expect(badge(server({ kind: "failed", value: "boom" }))).toEqual({ text: "rust-analyzer crashed", warn: true, tooltip: "boom" });
  });

  it("reads in the menu with memory", () => {
    expect(statusLine(server({ kind: "ready" }, { memory: 153 * 1024 * 1024 + 300 * 1024 })).text).toBe("Running — 153.3 MB");
    expect(bytes(1536 * 1024 * 1024)).toBe("1.5 GB");
    expect(boltTint([server({ kind: "ready" }), server({ kind: "starting" })])).toBe("var(--blue)");
    expect(boltTint([server({ kind: "ready" }), server({ kind: "failed", value: "" })])).toBe("var(--amber)");
    expect(boltTint([server({ kind: "ready" })])).toBe("var(--muted)");
  });
});

describe("navigation", () => {
  it("goes back to where a jump left from, and forward again", () => {
    let at: Spot = { path: "/a.rs", line: 3 };
    const shown: Spot[] = [];
    const unset = setNavigationHost({ here: () => at, show: (s) => (shown.push(s), (at = { path: s.path, line: s.line })) });
    navigation.set({ back: [], forward: [], at: null });
    jump({ path: "/b.rs", line: 10 });
    expect(at).toEqual({ path: "/b.rs", line: 10 });
    expect(goBack()).toBe(true);
    expect(at).toEqual({ path: "/a.rs", line: 3 });
    expect(goForward()).toBe(true);
    expect(at).toEqual({ path: "/b.rs", line: 10 });
    expect(goForward()).toBe(false);
    // A new jump drops what was ahead.
    goBack();
    jump({ path: "/c.rs", line: 1 });
    expect(navigation.get().forward).toEqual([]);
    unset();
  });
});
