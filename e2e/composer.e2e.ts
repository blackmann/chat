// The composer's chips: files picked from the @ menu, a page's annotations,
// pictures; each is one piece to the caret, the selection and the clipboard.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COMPOSER, start, write, type Page, type Started } from "./harness/index.ts";

const CHAT = '.pane[data-kind="chat"]:not([hidden])';
const CONTENT = `${COMPOSER} .cm-content`;
const CHIP = `${COMPOSER} .composer-chip`;

/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** The draft's text with each chip as `#`, how many chips are drawn, and where the caret is. */
const state = (page: Page) =>
  page.eval((e2e, c) => {
    const view = e2e.cm(c);
    return { text: view.state.doc.toString().replaceAll("\uFFFC", "#") as string, chips: document.querySelectorAll(`${c} .composer-chip`).length, caret: view.state.selection.main.head as number };
  }, COMPOSER);

const keys = async (page: Page, ...combos: string[]) => {
  for (const combo of combos) await page.key(combo, CONTENT);
};

async function newThread(page: Page) {
  await page.click('.threads-search button[aria-label="New thread"]');
  await page.see(`${CHAT} .chat-empty`);
  await page.eval((e2e, c) => e2e.cmSet(c, ""), COMPOSER);
}

/** Type `@query` and pick the file the menu offers first, which must be `name`. */
async function mention(page: Page, query: string, name: string) {
  await page.type(COMPOSER, `@${query}`);
  await page.wait(`the @ menu to offer ${name}`, (_, name) => document.querySelector('.composer-mentions .composer-menu-row[data-active] .composer-menu-label')?.textContent === name, [name]);
  await page.key("enter", CONTENT);
  await page.gone(".composer-mentions");
}

describe("chips in the composer", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "composer", before: (_, [project]) => write(`${project}/shot.png`, PNG) });
  });
  afterAll(() => s?.stop());

  // Old: composer_chips_edit_as_one_piece
  test("a chip edits as one piece", async () => {
    const { page } = s;
    await page.type(COMPOSER, "see ");
    // Picking from the @ menu with Enter adds a chip rather than sending.
    await mention(page, "uti", "util.rs");
    await page.type(COMPOSER, "now");
    expect(await state(page)).toEqual({ text: "see # now", chips: 1, caret: 9 });
    expect(await page.texts(CHIP)).toEqual(["util.rs"]);
    expect(await page.count(`${CHAT} .chat-user`), "nothing was sent").toBe(0);

    // Four steps back from the end land just after the chip; one more takes it whole.
    await keys(page, "left", "left", "left", "left", "backspace");
    expect(await state(page)).toMatchObject({ text: "see  now", chips: 0 });
    await keys(page, "cmd+z");
    expect(await state(page)).toMatchObject({ text: "see # now", chips: 1 });

    // Word moves treat the chip as a word.
    await keys(page, "cmd+right", "alt+left", "alt+left", "alt+shift+right");
    const selected = await page.eval((e2e, c) => {
      const view = e2e.cm(c);
      const { from, to } = view.state.selection.main;
      return { text: view.state.doc.sliceString(from, to).replaceAll("\uFFFC", "#") as string, lit: document.querySelectorAll(`${c} .composer-chip[data-selected]`).length };
    }, COMPOSER);
    expect(selected, "the chip alone is selected").toEqual({ text: "#", lit: 1 });

    // Copied with the rest of the text, it pastes back as a chip. The clipboard
    // is one made in the page, as the webview hands the composer; never the system's.
    await page.eval((e2e, c) => {
      const view = e2e.cm(c);
      e2e.key("cmd+a", view.contentDOM);
      const clip = new DataTransfer();
      view.contentDOM.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clip, bubbles: true, cancelable: true }));
      e2e.key("cmd+right", view.contentDOM);
      view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
    }, COMPOSER);
    expect(await state(page)).toMatchObject({ text: "see # nowsee # now", chips: 2 });
    // Cut takes the chips with it.
    await page.eval((e2e, c) => {
      const view = e2e.cm(c);
      e2e.key("cmd+a", view.contentDOM);
      view.contentDOM.dispatchEvent(new ClipboardEvent("cut", { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
    }, COMPOSER);
    expect(await state(page)).toEqual({ text: "", chips: 0, caret: 0 });

    // A chip at the very start, then sent: the agent is told the file's path.
    await mention(page, "uti", "util.rs");
    expect(await state(page)).toEqual({ text: "# ", chips: 1, caret: 2 });
    await page.type(COMPOSER, "now");
    await page.key("enter", CONTENT);
    await page.seeText("You said: @src/util.rs now", `${CHAT} .chat-text`);
    expect(await page.texts(`${CHAT} .chat-user .md-chip`)).toEqual(["util.rs"]);
    expect(await state(page)).toEqual({ text: "", chips: 0, caret: 0 });
  });

  /** What the backend tells the window when a page's annotation is made, changed or taken out. */
  const annotate = (page: Page, event: "browser_annotated" | "browser_reannotated", payload: unknown) =>
    page.evalAsync((e2e, label, event, payload) => e2e.invoke("plugin:event|emit_to", { target: { kind: "Webview", label }, event, payload }), page.label, event, payload);
  const note = (id: number, comment: string, n: number) => ({
    annotation: {
      id,
      comment,
      selector: "main > h1",
      html: "<h1>Title</h1>",
      text: "Title",
      styles: {},
      source: null,
      rect: { x: 0, y: 0, width: 10, height: 10 },
      viewport: { width: 800, height: 600 },
      url: "http://localhost/",
      title: "Page",
      screen: null,
      send: false,
      scope: null,
    },
    image: null,
    n,
  });
  /** Two annotations in the draft, then "ok" typed after them. */
  async function twoPins(page: Page) {
    await newThread(page);
    await annotate(page, "browser_annotated", { page: 1, note: note(1, "Bigger", 1) });
    await annotate(page, "browser_annotated", { page: 1, note: note(2, "Bluer", 2) });
    await page.wait("both chips", (_, chip) => document.querySelectorAll(chip).length === 2, [CHIP]);
    await page.type(COMPOSER, "ok");
    expect(await state(page)).toEqual({ text: "# # ok", chips: 2, caret: 6 });
    expect(await page.texts(CHIP)).toEqual(["1 Title", "2 Title"]);
  }

  // Old: annotation_chips_follow_their_pins. The pins are a page's, in the browser tab; the
  // events its backend sends the window are sent here in its place.
  test("annotation chips follow their pins", async () => {
    const { page } = s;
    await twoPins(page);
    // A pin changed in the page swaps its chip in place.
    await annotate(page, "browser_reannotated", { page: 1, old: note(1, "Bigger", 1), new: note(1, "Much bigger", 1) });
    await page.wait("the swap", (e2e, c) => e2e.cm(c).state.selection.main.head !== 6 || true, [COMPOSER]);
    expect(await state(page)).toMatchObject({ text: "# # ok", chips: 2 });
    // One taken out goes, the other stays.
    await annotate(page, "browser_reannotated", { page: 1, old: note(2, "Bluer", 2), new: null });
    await page.wait("the chip to go", (_, chip) => document.querySelectorAll(chip).length === 1, [CHIP]);
    expect(await page.texts(CHIP)).toEqual(["1 Title"]);
    expect((await state(page)).text.replace(/ +/g, " ")).toBe("# ok");
    // Sent, the agent hears the changed comment, and nothing of the pin taken out.
    await page.key("enter", CONTENT);
    await page.seeText("Much bigger", `${CHAT} .chat-text`);
    const said = await page.text(`${CHAT} .chat-transcript`);
    expect(said).not.toContain("Bluer");
  });

  // Old: annotation_chips_follow_their_pins. Known bugs (src/composer/composer.tsx, the
  // composer's `replaceChip`): swapping a chip moves the caret to just after it, and a chip
  // taken out leaves its space behind ("#  ok"); the old app kept the caret and took the space.
  test.fails("a swapped chip leaves the caret alone, and one taken out takes its space (known bug)", async () => {
    const { page } = s;
    await twoPins(page);
    await annotate(page, "browser_reannotated", { page: 1, old: note(1, "Bigger", 1), new: note(1, "Much bigger", 1) });
    await annotate(page, "browser_reannotated", { page: 1, old: note(2, "Bluer", 2), new: null });
    await page.wait("the chip to go", (_, chip) => document.querySelectorAll(chip).length === 1, [CHIP]);
    const after = await state(page);
    await page.eval((e2e, c) => e2e.cmSet(c, ""), COMPOSER);
    expect(after).toEqual({ text: "# ok", chips: 1, caret: 4 });
  });

  // Old: image_chips_preview_on_hover
  test("an image's chip previews it on hover, in the composer and once sent", async () => {
    const { page } = s;
    await newThread(page);
    await mention(page, "main.rs", "main.rs");
    await mention(page, "shot", "shot.png");
    expect(await page.texts(CHIP)).toEqual(["main.rs", "shot.png"]);
    const over = (selector: string, i: number) => page.eval((e2e, selector, i) => e2e.hover(document.querySelectorAll(selector)[i]), selector, i);
    const off = (selector: string, i: number) => page.eval((e2e, selector, i) => e2e.unhover(document.querySelectorAll(selector)[i]), selector, i);

    await over(CHIP, 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(await page.has(".composer-card"), "a source file has no preview").toBe(false);
    await off(CHIP, 0);

    await over(CHIP, 1);
    await page.see(".composer-card-image img");
    expect(decodeURIComponent(await page.eval(() => document.querySelector<HTMLImageElement>(".composer-card-image img")!.src))).toContain("/shot.png");
    await page.wait("the picture to load", () => (document.querySelector<HTMLImageElement>(".composer-card-image img")?.naturalWidth ?? 0) > 0);
    await off(CHIP, 1);
    await page.gone(".composer-card");

    // Sent, the image's chip in the thread previews it too; the file's doesn't.
    await page.key("enter", CONTENT);
    const SENT = `${CHAT} .chat-user .md-chip`;
    await page.wait("the message's chips", (_, sent) => document.querySelectorAll(sent).length === 2, [SENT]);
    expect(await page.texts(SENT)).toEqual(["main.rs", "shot.png"]);
    await over(SENT, 0);
    await new Promise((r) => setTimeout(r, 300));
    expect(await page.has(".md-chip-card"), "only the image's chip previews").toBe(false);
    await off(SENT, 0);
    await over(SENT, 1);
    await page.see(".md-chip-card-image");
    await off(SENT, 1);
    await page.gone(".md-chip-card");
  });
});
