// What a restart brings back: the tabs that were open, the threads (read in
// when they're opened), and the project and thread that were showing.
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { COMPOSER, send, settled, start, threadsOf, until, write, type Page, type Started } from "./harness/index.ts";

/** Show the Files page and open `rel` (a path in the project) from its tree. */
async function openFile(page: Page, project: string, rel: string) {
  if (!(await page.has(".files-tree"))) await page.menu("show_files");
  await page.see(".files-tree .tree-row");
  const parts = rel.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = path.join(project, ...parts.slice(0, i));
    const closed = await page.eval((_, d) => !![...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.dataset.closed === d), dir);
    if (closed) await page.eval((e2e, d) => e2e.click([...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.dataset.closed === d)!), dir);
    await page.wait(`${dir} to unfold`, (_, d) => ![...document.querySelectorAll<HTMLElement>(".tree-row")].some((r) => r.dataset.closed === d), [dir]);
  }
  const name = parts[parts.length - 1];
  await page.wait(`${name} in the tree`, (_, n) => [...document.querySelectorAll(".tree-row .line-text")].some((e) => e.textContent === n), [name]);
  await page.eval((e2e, n) => e2e.click([...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.querySelector(".line-text")?.textContent === n)!), name);
  await until(`a tab for ${name}`, async () => (await tabs(page)).some((t) => t.label === name));
}

/** The window's tabs in order: label, whether pinned, whether showing. */
const tabs = (page: Page) =>
  page.eval(() =>
    [...document.querySelectorAll<HTMLElement>(".tab-strip .tab")].map((t) => ({
      label: t.querySelector(".tab-label")?.textContent ?? "",
      pinned: !t.dataset.chat && !!t.querySelector(".tab-icon[data-pinned]"),
      active: !!t.dataset.active,
    })),
  );

describe("tabs", () => {
  let s: Started;
  beforeEach(async () => {
    s = await start({ name: "restart-tabs", before: (_, [project]) => write(path.join(project, "gone.txt"), "soon gone\n") });
  });
  afterEach(() => s?.stop());

  // Old: tabs_come_back_after_a_restart
  test("come back after a restart, in order, without the one whose file is gone", async () => {
    const { app, project } = s;
    let page = s.page;
    await openFile(page, project, "src/main.rs");
    await openFile(page, project, "gone.txt");
    await openFile(page, project, "src/util.rs");
    await page.rightClick(".tab-strip .tab", "util.rs");
    await page.click('[role="menuitem"]', "Pin");
    await until("util.rs to be pinned", async () => (await tabs(page)).find((t) => t.label === "util.rs")?.pinned);
    await page.click(".tab-strip .tab", "main.rs");
    const before = await tabs(page);
    expect(before.find((t) => t.active)?.label).toBe("main.rs");
    expect(before.map((t) => t.label).sort()).toEqual(["New thread", "gone.txt", "main.rs", "util.rs"].sort());
    // The interface tells the backend of its tabs a moment after they change.
    const savedTabs = () => (Object.values(JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).project_tabs ?? {})[0] as any)?.tabs ?? [];
    await until("the tabs to be saved", () => savedTabs().length === 4 && savedTabs().some((t: any) => t.pinned)).catch((e) => {
      throw new Error(`${e.message}: ${fs.readFileSync(path.join(s.config, "settings.json"), "utf8")}`);
    });

    await app.relaunch(() => fs.rmSync(path.join(project, "gone.txt")));
    page = app.main;
    await page.see(COMPOSER);
    const expected = before.filter((t) => t.label !== "gone.txt").map((t) => ({ label: t.label, pinned: t.pinned }));
    await until("the tabs to come back", async () => (await tabs(page)).length === expected.length).catch(async (e) => {
      throw new Error(`${e.message}: ${JSON.stringify(await tabs(page))}; saved ${JSON.stringify(JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).project_tabs)}`);
    });
    const after = await tabs(page);
    expect(after.map((t) => ({ label: t.label, pinned: t.pinned }))).toEqual(expected);
    // On the chat, not the tab that was showing.
    expect(after.find((t) => t.active)?.label).toBe("New thread");
    expect(await page.has(COMPOSER)).toBe(true);
    // A tab that came back still shows its file.
    await page.click(".tab-strip .tab", "util.rs");
    await page.seeText("Doubles a number", ".pane[data-kind=file]:not([hidden]) .cm-content");
  });
});

describe("threads", () => {
  let s: Started;
  const rows = (page: Page) => page.texts(".threads-list .thread-row .thread-title");
  const showing = (page: Page) => page.text(".thread-row[data-active] .thread-title");

  beforeAll(async () => {
    s = await start({ name: "restart-threads" });
    const { page, project } = s;
    // Two threads with something said in each ("explain" answers without asking to edit).
    await send(page, "explain the older one");
    await page.seeText("That is everything the strip does today.", ".chat-text", 30_000);
    await settled(page, project);
    await page.menu("new_thread");
    await page.wait("a blank thread to show", () => !document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-user'));
    await send(page, "explain the newer one");
    await page.seeText("That is everything the strip does today.", ".chat-text", 30_000);
    await settled(page, project);
    expect(await rows(page)).toEqual(["explain the newer one", "explain the older one"]);
  });
  afterAll(() => s?.stop());

  // Old: threads_load_when_opened
  test("after a restart the thread on show is there, and another is read in when opened", async () => {
    const { app, project } = s;
    await app.relaunch();
    const page = app.main;
    await page.see(COMPOSER);
    await page.seeText("explain the newer one", '.pane[data-kind="chat"] .chat-user');
    expect(await showing(page)).toBe("explain the newer one");
    expect(await rows(page)).toEqual(["explain the newer one", "explain the older one"]);
    const saved = await threadsOf(page, project);
    expect(saved.every((t) => t.row != null && !t.blank)).toBe(true);

    await page.click(".thread-row", "explain the older one");
    await page.seeText("explain the older one", '.pane[data-kind="chat"] .chat-user');
    await page.seeText("That is everything the strip does today.", '.pane[data-kind="chat"] .chat-text');
    // The agent's own replay of the session as it reloads is dropped.
    await settled(page, project);
    expect(await page.text('.pane[data-kind="chat"] .chat-transcript')).not.toContain("REPLAYED");
    expect(await page.count('.pane[data-kind="chat"] .chat-user')).toBe(1);

    // And back again.
    await page.click(".thread-row", "explain the newer one");
    await page.seeText("explain the newer one", '.pane[data-kind="chat"] .chat-user');
  });

  test("each finished thread leads with its agent's icon, and knows its last turn's model after a restart", async () => {
    const { app, project } = s;
    const icons = (page: Page) => page.count(".thread-row svg.state-done");
    const check = async (page: Page) => {
      expect((await threadsOf(page, project)).map((t) => t.model)).toEqual(["mock-large", "mock-large"]);
      expect(await icons(page)).toBe(2);
    };
    await check(app.main);
    await app.relaunch();
    await app.main.see(".thread-row .state-done");
    await check(app.main);
  });

  // Old: restart_resumes_the_last_project_and_thread
  test("a restart opens on the project and thread that were on show", async () => {
    const { app } = s;
    let page = app.main;
    await page.click(".thread-row", "explain the older one");
    await page.seeText("explain the older one", '.pane[data-kind="chat"] .chat-user');
    await until("the place to be saved", () => {
      const last = JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).last_open;
      return last && last.thread != null && last;
    });
    const older = JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).last_open;

    await app.relaunch();
    page = app.main;
    await page.see(COMPOSER);
    // The thread that was on show, not the latest.
    await page.seeText("explain the older one", '.pane[data-kind="chat"] .chat-user');
    expect(await showing(page)).toBe("explain the older one");
    expect(await page.text(".title-project")).toBe("demo");

    // Chats, on a thread never written to.
    await page.click('.rail-project[data-project-index="0"] .rail-tile');
    await page.wait("Chats to show", () => !document.querySelector('.rail-project[data-project-index="1"]')!.hasAttribute("data-active") && document.querySelector('.rail-project[data-project-index="0"]')!.hasAttribute("data-active"));
    await until("the place to be saved", () => JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).last_open?.project !== older.project);

    await app.relaunch();
    page = app.main;
    await page.see(COMPOSER);
    expect(await page.eval(() => document.querySelector('.rail-project[data-project-index="0"]')!.hasAttribute("data-active"))).toBe(true);
    expect(await page.eval(() => document.querySelector('.rail-project[data-project-index="1"]')!.hasAttribute("data-active"))).toBe(false);
    expect(await page.count('.pane[data-kind="chat"]:not([hidden]) .chat-user')).toBe(0);
  });
});

describe("the window", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "restart-window" });
  });
  afterAll(() => s?.stop());

  const saved = () => JSON.parse(fs.readFileSync(path.join(s.config, "settings.json"), "utf8")).window;
  /** Where the main window is, in logical pixels. */
  const frame = async (page: Page) => {
    const ask = <T>(what: string) => page.invoke<T>(`plugin:window|${what}`, { label: "main" });
    const [scale, at, size] = [await ask<number>("scale_factor"), await ask<{ x: number; y: number }>("outer_position"), await ask<{ width: number; height: number }>("inner_size")];
    return { x: at.x / scale, y: at.y / scale, width: size.width / scale, height: size.height / scale };
  };

  test("opens where it was left, at the size it was", async () => {
    const { app } = s;
    const moved = { x: 90, y: 70, width: 1100, height: 640 };
    await app.raw("!place 90 70 1100 640", "");
    await until("the window to move", async () => JSON.stringify(await frame(app.main)) === JSON.stringify(moved));
    // Kept once it's still, not only as the app quits.
    await until("its place to be saved", () => JSON.stringify(saved()) === JSON.stringify(moved));
    await app.relaunch();
    await app.main.see(COMPOSER);
    expect(await frame(app.main)).toEqual(moved);
    // The interface fills it.
    expect(await app.main.eval(() => [innerWidth, innerHeight])).toEqual([1100, 640]);

    // Moved just before quitting, that's kept too.
    await app.raw("!place 130 110 1200 680", "");
    await app.relaunch();
    await app.main.see(COMPOSER);
    expect(await frame(app.main)).toEqual({ x: 130, y: 110, width: 1200, height: 680 });
  });

  test("left on a screen that's gone, it opens within reach", async () => {
    const { app } = s;
    await app.relaunch(() => {
      const file = path.join(s.config, "settings.json");
      const settings = JSON.parse(fs.readFileSync(file, "utf8"));
      fs.writeFileSync(file, JSON.stringify({ ...settings, window: { x: 60_000, y: 40_000, width: 1100, height: 640 } }));
    });
    await app.main.see(COMPOSER);
    const at = await frame(app.main);
    expect(Math.abs(at.x)).toBeLessThan(20_000);
    expect(Math.abs(at.y)).toBeLessThan(20_000);
  });
});
