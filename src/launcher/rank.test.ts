import { describe, expect, it } from "vitest";
import { items, launcherCommandsOrder, mode, rankSymbols, score, symbolDetail, type Item } from "./rank.testkit";

describe("mode", () => {
  it("picks what to search by the first character", () => {
    expect(mode("term")).toEqual({ kind: "everything", query: "term" });
    expect(mode("#twice")).toEqual({ kind: "workspace", query: "twice" });
    expect(mode("  # twice ")).toEqual({ kind: "workspace", query: "twice" });
    expect(mode("@")).toEqual({ kind: "file", query: "" });
  });
});

describe("score", () => {
  it("matches characters in order", () => {
    expect(score("ot", "Open Terminal")).not.toBeNull();
    expect(score("oterm", "Open Terminal")).not.toBeNull();
    expect(score("to", "Open Terminal")).toBeNull();
  });

  it("prefers word starts and prefixes", () => {
    const term = score("term", "Open Terminal")!;
    const scattered = score("term", "Toggle Threads Sidebar") ?? -Infinity;
    expect(term).toBeGreaterThan(scattered);
    expect(score("new", "New Thread")!).toBeGreaterThan(score("new", "Go to File: renew") ?? -Infinity);
  });
});

const item = (name: string, section: Item<string>["section"]): Item<string> => ({ icon: "tag", name, detail: "", section, target: name });

describe("items", () => {
  const sources = {
    tabs: [item("main.rs", "Open tabs")],
    threads: Array.from({ length: 8 }, (_, i) => ({ ...item(`Thread ${i}`, "Recent threads"), activeAt: i })),
    commands: [item("New Thread", "Commands"), item("Open Terminal", "Commands")],
    projects: [item("Website", "Projects")],
  };

  it("offers tabs, the six latest threads and commands with nothing typed", () => {
    const listed = items(sources, "");
    expect(listed.map((i) => i.name)).toEqual(["main.rs", "Thread 7", "Thread 6", "Thread 5", "Thread 4", "Thread 3", "Thread 2", "New Thread", "Open Terminal"]);
  });

  it("ranks everything together once typed, projects too, ties in listing order", () => {
    expect(items(sources, "web").map((i) => i.name)).toEqual(["Website"]);
    const threads = items(sources, "thread");
    // Every thread matches now, not only the latest six; "New Thread" is a later word.
    expect(threads.length).toBe(9);
    expect(threads[0].name).toBe("Thread 7");
    expect(threads[threads.length - 1].name).toBe("New Thread");
  });

  it("lists at most forty", () => {
    const many = { ...sources, commands: Array.from({ length: 60 }, (_, i) => item(`Cmd ${i}`, "Commands")) };
    expect(items(many, "c")).toHaveLength(40);
  });
});

describe("symbols", () => {
  it("keeps the server's looser workspace finds after ours, but not a file's", () => {
    const names = ["fooBarBazQux", "xyz", "foo"];
    expect(rankSymbols(names, "foo", false)).toEqual([2, 0, 1]);
    expect(rankSymbols(names, "foo", true)).toEqual([2, 0]);
    // Nothing typed: in the order found.
    expect(rankSymbols(names, "", true)).toEqual([0, 1, 2]);
  });

  it("says what and where", () => {
    expect(symbolDetail(12, "Foo", 11, "src/a.rs")).toBe("function in Foo · src/a.rs:12");
    expect(symbolDetail(23, null, 0, null)).toBe("struct · 1");
  });

  it("names the registry's commands as the old panel did, in its order", () => {
    const listed = launcherCommandsOrder([
      { id: "go_back", title: "Go back", run: () => {} },
      { id: "new_thread", title: "New thread", keys: ["secondary-n"], run: () => {} },
      { id: "toggle_dashboard", title: "Usage dashboard", run: () => {} },
    ]);
    expect(listed.map((c) => c.name)).toEqual(["New Thread", "Go Back", "Usage dashboard"]);
    expect(listed[0].keys).toBe("secondary-n");
  });
});
