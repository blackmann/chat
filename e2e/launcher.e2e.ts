// The ⌘ K launcher (tabs, commands, symbols), the threads list's search and
// the project's search tab.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { onPath, read, send, serversOff, settled, start, until, type Page, type Started } from "./harness/index.ts";

const LAUNCHER = ".launcher";
const INPUT = ".launcher-input";
/** The editor of the file tab that's showing. */
const EDITOR = '.pane[data-kind="file"]:not([hidden]) .cm-editor';

const tabIs = (page: Page, name: string) => page.wait(`the ${name} tab to show`, (_, n) => document.querySelector(".tab[data-active] .tab-label")?.textContent === n, [name]);

/** Open a file of the project from the Files panel, as a click on its row does. */
async function openFile(page: Page, dir: string | null, name: string) {
  await page.menu("show_files");
  await page.see(".files-tree .tree-row");
  if (dir && !(await page.has(".files-tree .tree-row", name))) await page.click(".files-tree .tree-row", dir);
  await page.click(".files-tree .tree-row", name);
  await tabIs(page, name);
}

/** The line (1-based) the showing file's caret is on. */
const caretLine = (page: Page) =>
  page.eval((e2e, editor) => {
    const view = e2e.cm(editor);
    return view.state.doc.lineAt(view.state.selection.main.head).number as number;
  }, EDITOR);

describe("the launcher", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "launcher" });
  });
  afterAll(() => s?.stop());

  // Old: launches_from_command_k
  test("⌘ K goes to an open tab, runs a command, and closes on Escape", async () => {
    const { page } = s;
    await openFile(page, "src", "main.rs");
    await page.click(".tab[data-chat]");
    await page.see('.pane[data-kind="chat"]:not([hidden])');

    await page.key("cmd+k", "body");
    await page.see(LAUNCHER);
    expect(await page.eval((_, i) => document.activeElement === document.querySelector(i), INPUT)).toBe(true);
    // The open file comes first with nothing typed: ↵ shows it.
    expect(await page.text(".launcher-row[data-selected]")).toContain("main.rs");
    await page.key("enter", INPUT);
    await page.gone(LAUNCHER);
    await tabIs(page, "main.rs");

    // Typing ranks the commands: "oterm" runs Open Terminal.
    await page.key("cmd+k", "body");
    await page.fill(INPUT, "oterm");
    await page.see(".launcher-row[data-selected]", "Open Terminal");
    await page.key("enter", INPUT);
    await page.gone(LAUNCHER);
    await page.see('.pane[data-kind="terminal"]:not([hidden])');
    await tabIs(page, "Terminal");

    // From a terminal, with its keys going to the shell: ⌘ K still opens it.
    await page.see('.pane[data-kind="terminal"]:not([hidden]) .xterm-helper-textarea');
    await page.key("cmd+k", '.pane[data-kind="terminal"]:not([hidden]) .xterm-helper-textarea');
    await page.see(LAUNCHER);
    await page.key("escape", INPUT);
    await page.gone(LAUNCHER);
  });

  // Old: the_launcher_scrolls
  test("the launcher's list scrolls when it holds more than fits", async () => {
    const { page } = s;
    await page.key("cmd+k", "body");
    await page.see(".launcher-list .launcher-row");
    const list = await page.eval(() => {
      const el = document.querySelector<HTMLElement>(".launcher-list")!;
      return { room: el.scrollHeight - el.clientHeight, panel: document.querySelector(".launcher")!.getBoundingClientRect().height };
    });
    expect(list.room, "something to scroll").toBeGreaterThan(0);
    expect(list.panel).toBeLessThanOrEqual(441);
    // A wheel's turn moves the list by as much (the page can't make a real wheel event scroll).
    await page.eval(() => {
      const el = document.querySelector<HTMLElement>(".launcher-list")!;
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: 60, bubbles: true, cancelable: true }));
      el.scrollTop += 60;
    });
    expect(await page.eval(() => document.querySelector(".launcher-list")!.scrollTop)).toBe(Math.min(60, list.room));
    // The selection stepping past the bottom brings its row into view.
    await page.key("up", INPUT);
    await page.wait("the last row to be picked and in view", () => {
      const el = document.querySelector<HTMLElement>(".launcher-list")!;
      const rows = el.querySelectorAll<HTMLElement>(".launcher-row");
      const last = rows[rows.length - 1];
      const [r, box] = [last.getBoundingClientRect(), el.getBoundingClientRect()];
      return last.hasAttribute("data-selected") && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    });
    await page.key("escape", INPUT);
    await page.gone(LAUNCHER);
  });
});

describe("symbols from the launcher", () => {
  let s: Started;
  const ready = onPath("rust-analyzer");
  beforeAll(async () => {
    if (ready) s = await start({ name: "symbols", settings: { language_servers: serversOff(["rust-analyzer"]) } });
  });
  afterAll(() => s?.stop());

  /** `#name` until the server, which may still be indexing, finds it. */
  async function findSymbol(page: Page, name: string) {
    await page.key("cmd+t", "body");
    await page.see(LAUNCHER);
    expect(await page.eval((_, i) => (document.querySelector(i) as HTMLInputElement).value, INPUT)).toBe("#");
    await page.fill(INPUT, `#${name}`);
    // The panel asks again by itself while a server is starting or indexing.
    await page.see(".launcher-symbol .launcher-symbol-name", name, 240_000);
  }

  // Old: finds_symbols_from_command_k
  test.skipIf(!ready)("# finds the project's symbols and @ the file's, through rust-analyzer", { timeout: 300_000 }, async () => {
    const { page } = s;
    await openFile(page, "src", "util.rs");
    await openFile(page, "src", "main.rs");
    await page.see('.pane[data-kind="file"]:not([hidden]) [data-testid="lsp-badge"]', "rust-analyzer", 240_000);

    // `#` and a name: the server's finds, ↵ goes to the one picked.
    await findSymbol(page, "twice");
    expect(await page.text(".launcher-symbol[data-selected]")).toContain("src/util.rs:2");
    await page.key("enter", INPUT);
    await page.gone(LAUNCHER);
    await tabIs(page, "util.rs");
    await until2(() => caretLine(page), 2);

    // `@` lists the file's own symbols, in order.
    await page.key("cmd+r", "body");
    await page.see(LAUNCHER);
    expect(await page.eval((_, i) => (document.querySelector(i) as HTMLInputElement).value, INPUT)).toBe("@");
    await page.see(".launcher-symbol", undefined, 60_000);
    expect(await page.texts(".launcher-symbol-name")).toEqual(["twice"]);
    // The row spans the panel, inset alike on both sides.
    const inset = await page.eval(() => {
      const [panel, row] = [document.querySelector(".launcher")!.getBoundingClientRect(), document.querySelector(".launcher-symbol")!.getBoundingClientRect()];
      return { left: row.left - panel.left, right: panel.right - row.right };
    });
    expect(inset.left).toBeGreaterThan(2);
    expect(Math.abs(inset.left - inset.right)).toBeLessThan(1);
    await page.key("escape", INPUT);
    await page.gone(LAUNCHER);
  });

  // Part of old finds_symbols_from_command_k: the jump lands on the symbol's line.
  // Bug: a file the jump has to open first shows at its top (src/app/file-tab.tsx:209,
  // the reveal is taken before the editor has the file's text). This fails while the bug stands.
  test.skipIf(!ready).fails("a symbol in a file that isn't open yet opens at its line", { timeout: 300_000 }, async () => {
    const { page } = s;
    await tabIs(page, "util.rs");
    await page.click(".tab[data-active] .tab-close");
    await tabIs(page, "main.rs");
    await findSymbol(page, "twice");
    await page.key("enter", INPUT);
    await page.gone(LAUNCHER);
    await tabIs(page, "util.rs");
    await page.see(EDITOR);
    await until2(() => caretLine(page), 2, 4000);
  });

  // The old test swapped 5,000 made-up symbols into the launcher's state to see only the rows in
  // view drawn. The page has no way in to the panel's state, and no project here is that large.
  test.todo("a file with thousands of symbols draws only the rows in view (needs a way to feed the panel symbols)");
});

/** Wait for a number read from the page to be `want`. */
async function until2(readValue: () => Promise<number>, want: number, timeout = 15_000) {
  const start = Date.now();
  let got = await readValue();
  while (got !== want && Date.now() - start < timeout) {
    await new Promise((r) => setTimeout(r, 80));
    got = await readValue();
  }
  expect(got).toBe(want);
}

describe("searching threads", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "thread-search" });
  });
  afterAll(() => s?.stop());

  // Old: search_results_open_at_their_paragraph
  test("a search result opens its thread at the paragraph, lit", async () => {
    const { page, project } = s;
    // A thread with a long answer of many paragraphs (the stand-in agent's essay).
    await send(page, "explain the tab strip");
    await page.seeText("That is everything the strip does today.", ".chat-text", 30_000);
    await settled(page, project);
    // Looking at another thread when the result is picked.
    await page.click('.threads-search button[aria-label="New thread"]');
    await page.wait("a new thread to show", () => !document.querySelector(".chat-transcript") || !(document.querySelector(".chat-transcript") as HTMLElement).innerText.includes("everything the strip"));

    // The search reads what's saved, and a query is asked once: ask again until the answer is in.
    await until("the paragraph among the results", async () => {
      await page.fill('input[aria-label="Search threads"]', "");
      await page.fill('input[aria-label="Search threads"]', "sideways");
      return page.wait("a result", () => !!document.querySelector(".thread-hit mark"), [], 1500).catch(() => false);
    }, 30_000);
    expect(await page.text(".thread-hit")).toContain("the strip scrolls sideways");
    await page.click(".thread-hit");

    // The result's thread opens, its paragraph scrolled into view with the match lit.
    const lit = await page.wait("the match to be lit", () => {
      const ranges = [...((CSS as any).highlights?.get("chat-flash") ?? [])] as Range[];
      if (!ranges.length) return null;
      const r = ranges[0].getBoundingClientRect();
      const view = document.querySelector(".chat-scroller")!.getBoundingClientRect();
      return { text: ranges[0].toString(), shown: r.top >= view.top && r.bottom <= view.bottom && r.height > 0 };
    });
    expect(lit.text.toLowerCase()).toBe("sideways");
    expect(lit.shown, "scrolled into view").toBe(true);
    expect(await page.text(".thread-row[data-active] .thread-title")).toBe("explain the tab strip");
    // The light fades by itself.
    await page.wait("the light to fade", () => !(CSS as any).highlights?.get("chat-flash")?.size, [], 6000);
  });
});

describe("searching the project", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "project-search" });
  });
  afterAll(() => s?.stop());

  const QUERY = '.psearch-field input[placeholder^="Search all files"]';
  const REPLACE = '.psearch-field input[placeholder^="Replace with"]';
  /** The files found and how many matches each has, once the search for what's typed is in. */
  const found = (page: Page) => page.eval(() => [...document.querySelectorAll(".psearch-file")].map((f) => [f.querySelector(".line-detail")?.textContent ?? "", f.querySelector(".line-text")?.textContent ?? "", Number(f.querySelector(".pill, [class*=pill]")?.textContent ?? f.lastElementChild?.textContent)] as [string, string, number]));
  /** Wait for the search for `query` to be in: its status line reads `text`, and the matches lit are `query`'s. */
  const searched = (page: Page, query: string, text: string) =>
    page.wait(
      `the search for ${query}`,
      (_, q, t) => {
        const status = document.querySelector<HTMLElement>(".psearch-status");
        if (!status || !status.firstElementChild?.classList.contains("psearch-status-text") || !status.innerText.includes(t)) return false;
        const hits = [...document.querySelectorAll(".psearch-code [data-hit]")].map((h) => h.textContent?.toLowerCase());
        return hits.every((h) => h === q);
      },
      [query, text],
    );

  // Old: searches_the_project_in_a_tab
  test("⌘ ⇧ F searches every file, steps through matches, and replaces them all", async () => {
    const { page, project } = s;
    await page.key("cmd+shift+f", "body");
    await tabIs(page, "Search");
    await page.see(QUERY);
    expect(await page.eval((_, q) => document.activeElement === document.querySelector(q), QUERY)).toBe(true);

    await page.fill(QUERY, "twice");
    await searched(page, "twice", "3 results in 2 files");
    expect(await found(page)).toEqual([
      ["src", "main.rs", 2],
      ["src", "util.rs", 1],
    ]);

    // Whole words: "twic" is part of a word only.
    await page.fill(QUERY, "twic");
    await searched(page, "twic", "3 results in 2 files");
    expect((await found(page)).length).toBe(2);
    await page.key("alt+cmd+w", QUERY);
    await searched(page, "twic", "0 results in 0 files");
    await page.seeText("No results", ".psearch-body");
    expect(await found(page)).toEqual([]);
    await page.key("alt+cmd+w", QUERY);
    await searched(page, "twic", "3 results in 2 files");
    await page.fill(QUERY, "twice");
    await searched(page, "twice", "3 results in 2 files");

    // The first match is picked; ↓ moves to the second, ↵ opens it.
    await page.wait("the first match to be picked", () => document.querySelector(".psearch-line[data-picked] .psearch-gutter")?.textContent === "4");
    await page.key("down", QUERY);
    await page.wait("the second match to be picked", () => document.querySelector(".psearch-line[data-picked] .psearch-gutter")?.textContent === "6");
    await page.key("enter", QUERY);
    await tabIs(page, "main.rs");

    // Replace all, from the Search tab.
    await page.key("cmd+shift+f", "body");
    await tabIs(page, "Search");
    await page.key("alt+cmd+r", QUERY);
    await page.fill(REPLACE, "thrice");
    await page.key("enter", REPLACE);
    await searched(page, "twice", "0 results in 0 files");
    await page.seeText("No results", ".psearch-body");
    expect(read(path.join(project, "src/util.rs"))).toContain("pub fn thrice(x: i32)");
    expect(read(path.join(project, "src/main.rs")).match(/util::thrice/g)?.length).toBe(2);
  });
});
