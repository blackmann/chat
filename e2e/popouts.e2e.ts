// Windows of their own: a file or a thread out of the main window, tabs
// moving between windows, and the main window's own tabs in its title.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { COMPOSER, send, settled, start, threadsOf, until, write, type App, type Page, type Started } from "./harness/index.ts";

/** Show the Files page and open `rel` (a path in the project) from its tree. */
async function openFile(page: Page, project: string, rel: string) {
  if (!(await page.has(".files-tree"))) await page.menu("show_files");
  await page.see(".files-tree .tree-row");
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = path.join(project, ...parts.slice(0, i));
    // A folder still closed says so on its row.
    const closed = await page.eval((_, d) => !![...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.dataset.closed === d), dir);
    if (closed) await page.eval((e2e, d) => e2e.click([...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.dataset.closed === d)!), dir);
    await page.wait(`${dir} to unfold`, (_, d) => ![...document.querySelectorAll<HTMLElement>(".tree-row")].some((r) => r.dataset.closed === d), [dir]);
  }
  const name = parts[parts.length - 1];
  await page.wait(`${name} in the tree`, (_, n) => [...document.querySelectorAll(".tree-row .line-text")].some((e) => e.textContent === n), [name]);
  await page.eval((e2e, n) => e2e.click([...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.querySelector(".line-text")?.textContent === n)!), name);
}

/** The main window's tabs, by label, the chat first. */
const tabs = (page: Page) => page.texts(".tab-strip .tab .tab-label");
/** A window of its own's tabs. */
const popTabs = (page: Page) => page.texts(".popout-strip .popout-tab .tab-label");
const windows = async (app: App) => (await app.windows()).windows;

/** Pick an item of the context menu that's open. */
async function pick(page: Page, label: string) {
  await page.click('[role="menuitem"]', label);
}

/** A main-window tab's menu, by the tab's label. */
async function tabMenu(page: Page, label: string, item: string) {
  await page.rightClick(".tab-strip .tab", label);
  await pick(page, item);
}

/** Files let go over `selector`, as Tauri tells the interface of a drop from Finder. */
async function drop(page: Page, selector: string, paths: string[]) {
  await page.see(selector);
  await page.evalAsync(
    (e2e, label, selector, paths) => {
      const r = e2e.need(selector).getBoundingClientRect();
      // In points, as macOS gives them on any screen.
      const position = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      return e2e.invoke("plugin:event|emit_to", { target: { kind: "Webview", label }, event: "tauri://drag-drop", payload: { paths, position } }).then(() => true);
    },
    page.label,
    selector,
    paths,
  );
}

/** Close a window as its close button asks to (unsaved edits would be asked about first). */
const closeWindow = (page: Page) => page.eval((e2e, label) => void e2e.invoke("plugin:window|close", { label }), page.window);

const held = (page: Page) => page.invoke<Array<{ kind: string; path?: string; thread?: number }>>("popouts_held");

describe("windows of their own", () => {
  let s: Started;
  beforeEach(async () => {
    s = await start({ name: "popouts" });
  });
  afterEach(() => s?.stop());

  // Old: detaches_a_file_into_its_own_window
  test("a file's tab goes out to a window of its own, and comes back", async () => {
    const { app, page, project } = s;
    const file = path.join(project, "src/util.rs");
    await openFile(page, project, "src/util.rs");
    await until("a tab for the file", async () => (await tabs(page)).includes("util.rs"));

    await tabMenu(page, "util.rs", "Open in new window");
    const out = await app.newWindow(["main"]);
    await until("the tab to leave the strip", async () => !(await tabs(page)).includes("util.rs"));
    // Still open, in its window: named in the title, its text in an editor.
    expect(await out.text(".detached-name")).toBe("util.rs");
    await out.seeText("Doubles a number", ".pane[data-kind=file] .cm-content");
    expect(await popTabs(out)).toEqual(["util.rs"]);
    expect(await windows(app)).toHaveLength(2);
    expect(await held(page)).toEqual([{ kind: "file", path: file }]);
    expect(await out.has("button", "Move to main window")).toBe(true);

    // Opening it again goes to its window rather than adding a tab.
    await openFile(page, project, "src/util.rs");
    await page.rightClick(".tree-row", "util.rs");
    await pick(page, "Open in new window");
    await new Promise((r) => setTimeout(r, 500));
    expect(await tabs(page)).not.toContain("util.rs");
    expect(await windows(app)).toHaveLength(2);

    // Back to a tab (let go on the main window's strip): the window closes, the file stays open.
    await drop(page, ".tab-strip", [file]);
    await until("its window to close", async () => (await windows(app)).length === 1);
    await until("its tab to be back", async () => (await tabs(page)).includes("util.rs"));
    await page.seeText("Doubles a number", ".pane[data-kind=file]:not([hidden]) .cm-content");
    expect(await held(page)).toEqual([]);

    // Closing a detached window lets the file go.
    await tabMenu(page, "util.rs", "Open in new window");
    const again = await app.newWindow(["main"]);
    await again.see(".popout-tab");
    await closeWindow(again);
    await until("the window to go", async () => (await windows(app)).length === 1);
    await until("nothing to hold the file", async () => (await held(page)).length === 0);
    expect(await tabs(page)).not.toContain("util.rs");
  });

  // Old: detaches_a_file_into_its_own_window (its Move to main window step)
  test("Move to main window brings a tab back", async () => {
    const { app, page, project } = s;
    await openFile(page, project, "src/util.rs");
    await tabMenu(page, "util.rs", "Open in new window");
    const out = await app.newWindow(["main"]);
    await until("the tab to leave the strip", async () => !(await tabs(page)).includes("util.rs"));
    await out.click("button", "Move to main window");
    await until("its window to close", async () => (await windows(app)).length === 1);
    await until("its tab to be back", async () => (await tabs(page)).includes("util.rs"));
    await page.seeText("Doubles a number", ".pane[data-kind=file]:not([hidden]) .cm-content");
    expect(await held(page)).toEqual([]);
  });

  // Old: popout_windows_hold_tabs
  test("a window holds several tabs: files dropped in, threads, and closes with its last", async () => {
    const { app, page, project } = s;
    const util = path.join(project, "src/util.rs");
    const main = path.join(project, "src/main.rs");
    const cargo = path.join(project, "Cargo.toml");
    await openFile(page, project, "src/util.rs");
    await page.rightClick(".tree-row", "util.rs");
    await pick(page, "Open in new window");
    const out = await app.newWindow(["main"]);
    await until("the file in its window", async () => (await popTabs(out)).join() === "util.rs");
    // It went out from the tree's menu: the tab the click opened stays in neither place twice.
    await until("the tab to leave the strip", async () => !(await tabs(page)).includes("util.rs"));

    // Dropped from Finder: a tab in the same window. Folders are passed over.
    await drop(out, ".detached-body", [main, path.join(project, "src")]);
    await until("the dropped file's tab", async () => (await popTabs(out)).join() === "util.rs,main.rs");
    expect(await windows(app)).toHaveLength(2);
    expect(await out.text(".popout-tab[data-active] .tab-label")).toBe("main.rs");
    await out.seeText("util::twice(21)", ".pane[data-kind=file]:not([hidden]) .cm-content");

    // A file from the project's tree dropped on the window lands in it too.
    await drop(out, ".detached-body", [cargo]);
    await until("three tabs", async () => (await popTabs(out)).length === 3);
    expect(await tabs(page)).not.toContain("Cargo.toml");

    // A thread joins as a tab (⌘ N in the window), with its transcript and composer.
    await out.menu("new_thread");
    await until("a thread's tab", async () => (await popTabs(out)).length === 4);
    await out.see(".pane[data-kind=thread]:not([hidden]) .composer-input .cm-content");
    expect(await windows(app)).toHaveLength(2);
    expect((await held(page)).map((t) => t.kind)).toEqual(["file", "file", "file", "thread"]);

    // Let go on the main window's tab strip: back in a tab there, out of the window.
    await drop(page, ".tab-strip", [main]);
    await until("main.rs back in the strip", async () => (await tabs(page)).includes("main.rs"));
    await until("main.rs out of the window", async () => !(await popTabs(out)).includes("main.rs"));
    expect(await windows(app)).toHaveLength(2);

    // Closing tabs one by one: the window goes with the last, and what it held with it.
    for (let left = 3; left > 0; left--) {
      await out.click(".popout-tab .popout-tab-close");
      if (left > 1) await until("a tab to close", async () => (await popTabs(out)).length === left - 1);
    }
    await until("the window to go with its last tab", async () => (await windows(app)).length === 1);
    await until("nothing held", async () => (await held(page)).length === 0);
  });

  // The rest of popout_windows_hold_tabs: tabs torn off by dragging them out of
  // a window are the OS's drag (drag_out.rs), which only real pointer input starts.
  test.skip("a tab dragged out and let go over nothing opens in a window of its own (needs an OS drag)", () => {});

  // Old: popout_windows_hold_tabs (a main-window tab dropped on the window lands in it, and leaves the strip)
  test("a file open in a main-window tab, dropped on a window, moves there", async () => {
    const { app, page, project } = s;
    await openFile(page, project, "src/util.rs");
    await tabMenu(page, "util.rs", "Open in new window");
    const out = await app.newWindow(["main"]);
    await openFile(page, project, "Cargo.toml");
    await until("a tab for Cargo.toml", async () => (await tabs(page)).includes("Cargo.toml"));
    await drop(out, ".detached-body", [path.join(project, "Cargo.toml")]);
    await until("two tabs", async () => (await popTabs(out)).length === 2);
    await until("moved, not copied", async () => !(await tabs(page)).includes("Cargo.toml"), 3000);
  });

  // Old: new_window_holds_a_new_thread
  test("New Window holds a new thread, and what's typed there goes to it", async () => {
    const { app, page, project } = s;
    const before = (await threadsOf(page, project)).map((t) => t.id);
    const showing = await page.text(".thread-row[data-active] .thread-title");
    await page.menu("new_window");
    const out = await app.newWindow(["main"]);
    expect(await windows(app)).toHaveLength(2);
    await out.see(".pane[data-kind=thread] .composer-input .cm-content");
    const thread = Number(await out.eval(() => new URLSearchParams(location.search).get("thread")));
    expect(before).not.toContain(thread);
    expect(await held(page)).toEqual([{ kind: "thread", thread }]);
    // The main window's chat stays where it was.
    expect(await page.text(".thread-row[data-active] .thread-title")).toBe(showing);
    expect(await page.count(".thread-row[data-active]")).toBe(1);

    // Typed in its window, sent to its thread.
    await send(out, "hello there", ".pane[data-kind=thread] .composer-input");
    await out.seeText("hello there", ".chat-user");
    await until("the message to reach the window's thread", async () => (await threadsOf(page, project)).find((t) => t.id === thread)?.title === "hello there");
    expect(await page.count('.pane[data-kind="chat"] .chat-user')).toBe(0);
    await out.click('[data-testid="permission-allow"]');
    await out.seeText("the build passes", ".chat-text");
    await settled(page, project);
  });

  // Old: new_window_holds_a_new_thread (a blank thread in a window isn't taken for ⌘ N)
  test("New Thread in the main window doesn't take a window's blank thread", async () => {
    const { app, page, project } = s;
    await page.menu("new_window");
    const out = await app.newWindow(["main"]);
    const thread = Number(await out.eval(() => new URLSearchParams(location.search).get("thread")));
    await page.menu("new_thread");
    await new Promise((r) => setTimeout(r, 500));
    // What the main window's composer sends must not land in the window's thread.
    await send(page, "from the main window");
    await page.seeText("from the main window", '.pane[data-kind="chat"] .chat-user');
    await until("the message to be filed", async () => (await threadsOf(page, project)).some((t) => t.title === "from the main window"));
    const got = (await threadsOf(page, project)).find((t) => t.title === "from the main window")!;
    try {
      expect(got.id).not.toBe(thread);
    } finally {
      await page.click('[data-testid="permission-allow"]').catch(() => {});
      await settled(page, project).catch(() => {});
    }
  });
});

describe("the main window's tabs", () => {
  let s: Started;
  const names = Array.from({ length: 12 }, (_, n) => `a_rather_long_name_${n}.rs`);
  beforeEach(async () => {
    s = await start({
      name: "title",
      before: (_, [project]) => {
        for (const name of names) write(path.join(project, "src", name), "");
      },
    });
  });
  afterEach(() => s?.stop());

  type Box = { left: number; top: number; right: number; bottom: number; width: number };
  const box = (page: Page, selector: string, text?: string) =>
    page.eval(
      (e2e, s, t) => {
        const r = e2e.need(s, t ?? undefined).getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
      },
      selector,
      text ?? null,
    ) as Promise<Box>;
  const active = (page: Page) => page.text(".tab-strip .tab[data-active] .tab-label");
  /** Wait for the panels to finish sliding: a box that has stopped changing. */
  async function still(page: Page, selector: string): Promise<Box> {
    let last = await box(page, selector);
    return until("the layout to settle", async () => {
      await new Promise((r) => setTimeout(r, 150));
      const now = await box(page, selector);
      const same = JSON.stringify(now) === JSON.stringify(last);
      last = now;
      return same && now;
    });
  }

  // Old: workspace_tabs_live_in_the_title
  test("they sit in the title, stay put as the side panel changes, and scroll when there are many", async () => {
    const { page, project } = s;
    await openFile(page, project, "src/main.rs");
    await until("the file's tab", async () => (await tabs(page)).includes("main.rs"));
    await still(page, ".tab-scroll");
    const chat = await box(page, ".tab[data-chat]");
    const editor = await box(page, ".tab-scroll .tab", "main.rs");
    const title = await box(page, ".titlebar");
    expect(chat.right).toBeLessThanOrEqual(editor.left);
    expect(editor.bottom).toBeLessThanOrEqual(title.bottom);

    // The side panel's pages come and go without moving them.
    for (const at of [1, 2, 0]) {
      await page.eval((e2e, at) => e2e.click(document.querySelectorAll(".side-switch")[at]), at);
      await new Promise((r) => setTimeout(r, 200));
      expect(await box(page, ".tab[data-chat]")).toEqual(chat);
      expect(await box(page, ".tab-scroll .tab", "main.rs")).toEqual(editor);
    }

    // The chat's tab shows the chat; folding the side panel leaves the composer's width to grow, not jump about.
    await page.click(".tab[data-chat]");
    expect(await page.has(COMPOSER)).toBe(true);
    expect(await page.eval(() => document.querySelector(".tab[data-chat]")!.hasAttribute("data-active"))).toBe(true);
    // The page showing, clicked again, folds the panel; the file's tab is still there to go to.
    await page.eval((e2e) => e2e.click(document.querySelector(".side-switch[data-on]")!));
    await page.wait("the side panel to fold", () => document.querySelector<HTMLElement>(".app")!.dataset.rightShown !== "true");
    await page.click(".tab-scroll .tab", "main.rs");
    expect(await active(page)).toBe("main.rs");

    // More than fit: the one opened is scrolled to.
    await page.menu("show_files");
    await page.see(".files-tree .tree-row");
    for (const name of names) {
      await openFile(page, project, `src/${name}`);
      await until(`a tab for ${name}`, async () => (await tabs(page)).includes(name));
    }
    expect(await tabs(page)).toHaveLength(14);
    // Folded away, the strip has the room the panel took.
    await page.menu("toggle_side");
    await page.wait("the side panel to fold", () => document.querySelector<HTMLElement>(".app")!.dataset.rightShown !== "true");
    const strip = await still(page, ".tab-scroll");
    const switcher = await box(page, ".side-switcher");
    const last = names[names.length - 1];
    expect(await active(page)).toBe(last);
    expect(strip.right).toBeLessThanOrEqual(switcher.left);
    expect(switcher.right).toBeLessThanOrEqual(await page.eval(() => innerWidth));
    expect(await page.eval(() => {
      const el = document.querySelector(".tab-scroll")!;
      return el.scrollWidth > el.clientWidth;
    })).toBe(true);
    const shown = async (label: string, within: Box) => {
      const tab = await box(page, ".tab-scroll .tab", label);
      return tab.left >= within.left - 1 && tab.right <= within.right + 1;
    };
    await until("the tab opened to scroll into view", () => shown(last, strip));

    // Opening the side panel narrows the strip (whether the tab stays in view is the next test's).
    await page.menu("toggle_side");
    await page.wait("the side panel to show", () => document.querySelector<HTMLElement>(".app")!.dataset.rightShown === "true");
    const narrow = await still(page, ".tab-scroll");
    expect(narrow.width).toBeLessThan(strip.width);

    // Scrolled back (as the wheel over the strip does), the first is in reach again.
    await page.eval(() => {
      const el = document.querySelector(".tab-scroll")!;
      el.scrollLeft = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await until("the first tab back in view", () => shown("main.rs", narrow));
    await page.click(".tab-scroll .tab", "main.rs");
    expect(await active(page)).toBe("main.rs");

    // The Files page lists them too, above the tree.
    if (!(await page.has(".files-open"))) await page.menu("show_files");
    await page.see(".files-open .open-tab");
    expect(await page.texts(".files-open .open-tab .line-text")).toEqual(["main.rs", ...names]);
    await page.click(".files-open .open-tab", names[0]);
    expect(await active(page)).toBe(names[0]);
    await page.click(".files-open .open-tab", "main.rs");
    expect(await active(page)).toBe("main.rs");

    // Its close button, which takes the icon's place under the pointer.
    await page.hover(".tab-scroll .tab", "main.rs");
    await page.eval((e2e) => e2e.click(e2e.need(".tab-scroll .tab", "main.rs").querySelector(".tab-close")!));
    await until("the tab to close", async () => !(await tabs(page)).includes("main.rs"));
    expect(fs.existsSync(path.join(project, "src/main.rs"))).toBe(true);
  });

  // Old: workspace_tabs_live_in_the_title (opening the inspector narrows the strip; the tab stays in view)
  test("the showing tab stays in view when the side panel narrows the strip", async () => {
    const { page, project } = s;
    for (const name of names) {
      await openFile(page, project, `src/${name}`);
      await until(`a tab for ${name}`, async () => (await tabs(page)).includes(name));
    }
    await page.menu("toggle_side");
    await page.wait("the side panel to fold", () => document.querySelector<HTMLElement>(".app")!.dataset.rightShown !== "true");
    const wide = await still(page, ".tab-scroll");
    await page.menu("toggle_side");
    await page.wait("the side panel to show", () => document.querySelector<HTMLElement>(".app")!.dataset.rightShown === "true");
    const narrow = await still(page, ".tab-scroll");
    expect(narrow.width).toBeLessThan(wide.width);
    const tab = await box(page, ".tab-scroll .tab", names[names.length - 1]);
    expect(tab.left).toBeGreaterThanOrEqual(narrow.left - 1);
    expect(tab.right).toBeLessThanOrEqual(narrow.right + 1);
  });
});
