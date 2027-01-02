// The browser tab and canvases: a page from the project in a tab, and a
// `chat://canvas/<folder>` link in the transcript opening its board.
// Pages are the project's own files (chat://files/…): nothing is loaded from the network.
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { allow, send, settled, start, until, write, type App, type Page, type Started } from "./harness/index.ts";

const tabs = (page: Page) => page.texts(".tab-strip .tab .tab-label");
const active = (page: Page) => page.text(".tab-strip .tab[data-active] .tab-label");
/** The pages' webviews (each browser tab has one, under the interface). */
const pages = async (app: App) => (await app.windows()).webviews.filter((w) => w.startsWith("page-"));

describe("the browser tab", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({
      name: "browser",
      before: (_, [project]) => {
        write(path.join(project, "page.html"), '<!doctype html><title>Hello page</title><h1 id="h">Hi from disk</h1>');
        // A canvas as canvas.rs's `create` leaves one: its folder, manifest, tokens and kit.
        const canvas = path.join(project, ".chat/canvases/recipes");
        write(path.join(canvas, "canvas.json"), JSON.stringify({ name: "Recipes", platform: "web", frame: "desktop", artboards: [] }) + "\n");
        write(path.join(canvas, "tokens.css"), ":root {}\n");
        write(path.join(canvas, "kit.css"), "");
        write(path.join(canvas, "screens/.keep"), "");
        write(path.join(project, ".chat/canvases/.gitignore"), "*\n");
      },
    });
  });
  afterAll(() => s?.stop());

  // No old e2e test: a smoke of the tab itself.
  test("opens blank, loads a file of the project by its path, and closes with its tab", async () => {
    const { app, page, project } = s;
    expect(await pages(app)).toEqual([]);
    await page.menu("open_browser");
    await page.see(".pane:not([hidden]) .browser-tab .browser-start");
    await page.seeText("Open a page", ".browser-start-title");
    // The project's canvases are offered on a blank tab.
    await page.seeText("Recipes", ".browser-start-item");
    const [label] = await until("the page's webview", async () => {
      const now = await pages(app);
      return now.length === 1 && now;
    });

    await page.fill(".pane:not([hidden]) .browser-address input", "page.html");
    await page.key("enter", ".pane:not([hidden]) .browser-address input");
    // The tab takes the page's title, and the address says where it is.
    await until("the tab to be named for the page", async () => (await tabs(page)).includes("Hello page"));
    expect(await active(page)).toBe("Hello page");
    const url = `chat://files${path.join(project, "page.html")}`;
    await page.wait("the address to follow", (_, url) => document.querySelector<HTMLInputElement>(".pane:not([hidden]) .browser-address input")?.value === url, [url]);
    await page.gone(".pane:not([hidden]) .browser-start");
    // The page itself, in its own webview.
    const loaded = app.page(label);
    await loaded.wait("the page to load", () => document.querySelector("#h")?.textContent === "Hi from disk");
    expect(await loaded.eval(() => location.href)).toBe(url);
    // None of the app's commands are a page's.
    await expect(loaded.evalAsync((e2e) => e2e.invoke("projects"))).rejects.toThrow();

    // Closing the tab closes its page.
    await page.hover(".tab-scroll .tab", "Hello page");
    await page.eval((e2e) => e2e.click(e2e.need(".tab-scroll .tab", "Hello page").querySelector(".tab-close")!));
    await until("the tab to close", async () => !(await tabs(page)).includes("Hello page"));
    await until("its page to close", async () => (await pages(app)).length === 0);
  });

  // Old: a_canvas_link_opens_its_board
  test("a canvas link in the transcript opens its board in a tab", async () => {
    const { app, page, project } = s;
    await page.click(".tab[data-chat]");
    // The stand-in agent says back what it was told, links and all.
    await send(page, "see [Recipes](chat://canvas/recipes) and [Gone](chat://canvas/gone)");
    await page.see(".chat-text a.md-chip-link", "Recipes");
    await allow(page);
    await settled(page, project);
    const before = await tabs(page);

    // A canvas that isn't there: nothing to open, and it says so.
    await page.click(".chat-text a.md-chip-link", "Gone");
    await page.seeText("There's no canvas “gone” in this project.");
    expect(await tabs(page)).toEqual(before);
    expect(await pages(app)).toEqual([]);

    // The one that is opens in a browser tab, named for it, and shows.
    await page.click(".chat-text a.md-chip-link", "Recipes");
    await until("a tab for the canvas", async () => (await tabs(page)).length === before.length + 1);
    await until("the tab to be named for the canvas", async () => (await active(page)) === "Recipes");
    await page.see(".pane:not([hidden]) .browser-tab");
    const [label] = await until("the board's page", async () => {
      const now = await pages(app);
      return now.length === 1 && now;
    });
    const board = app.page(label);
    const dir = `chat://files${path.join(project, ".chat/canvases/recipes")}/`;
    await until("the board to load", async () => (await board.eval(() => location.href)) === dir);
    // It never left the window it was clicked in.
    expect(await page.eval(() => location.href)).toContain("window=main");

    // Clicked again, the tab already showing it comes forward rather than another.
    await page.click(".tab[data-chat]");
    await page.click(".chat-text a.md-chip-link", "Recipes");
    await until("the canvas's tab to show again", async () => (await active(page)) === "Recipes");
    expect(await tabs(page)).toHaveLength(before.length + 1);
    expect(await pages(app)).toHaveLength(1);
  });
});
