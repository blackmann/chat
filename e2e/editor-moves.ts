// What the editor's tests share: opening files from the tree, and the mouse
// at a character of a CodeMirror view (a file's editor or a diff).
import type { Page } from "./harness/index.ts";

/** The file tab that's showing, and its editor. */
export const FILE = '.pane[data-kind="file"]:not([hidden])';
export const EDITOR = `${FILE} .file-editor`;
export const DIFF = '.pane[data-kind="git_diff"]:not([hidden])';


/** The side panel's page (Context, Changes, Files), opened from the title bar's switcher. */
export async function side(page: Page, title: "Context" | "Changes" | "Files") {
  const nth = { Context: 1, Changes: 2, Files: 3 }[title];
  const shown = await page.eval((_, t) => document.querySelector(".side-title")?.textContent === t, title);
  if (!shown) await page.click(`.side-switcher .side-switch:nth-child(${nth})`);
  await page.seeText(title, ".side-title");
}

/** Open a project file from the Files tree, as clicks on its folders and then its row. */
export async function openFile(page: Page, rel: string) {
  await side(page, "Files");
  const parts = rel.split("/");
  const row = (name: string) =>
    page.wait(`${name} in the tree`, (e2e, n) => {
      const found = [...document.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.querySelector(".line-text")?.textContent === n);
      if (!found) return false;
      // A closed folder opens; an open one is left as it is.
      if (found.getAttribute("aria-expanded") !== "true") e2e.click(found);
      return true;
    }, [name]);
  for (const part of parts) await row(part);
  await page.seeText(parts[parts.length - 1], `${FILE} .pane-header-name`);
  await page.see(`${EDITOR} .cm-content, ${FILE} .file-rendered`);
}

/** The window counts as in front: CodeMirror only has focus (and so only
 *  loses it, which is when a file saves) in a document that does. The app
 *  runs behind whatever the person at the machine is using. */
export async function inFront(page: Page) {
  await page.eval(() => {
    document.hasFocus = () => true;
  });
}

/** The clipboard the app reads and writes, kept in the page so the real one
 *  isn't touched: the clipboard plugin's commands are answered here, at the
 *  `fetch` Tauri's IPC goes through, and never reach the backend. */
export async function fakeClipboard(page: Page) {
  await page.eval(() => {
    const w = window as any;
    if (w.__clip !== undefined) return;
    w.__clip = "";
    const real = window.fetch.bind(window);
    const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json", "Tauri-Response": "ok" } });
    window.fetch = (input: any, init?: any) => {
      const url = decodeURIComponent(typeof input === "string" ? input : (input?.url ?? String(input)));
      if (url.startsWith("ipc://") && url.includes("plugin:clipboard-manager|")) {
        if (url.endsWith("write_text")) {
          const body = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body);
          w.__clip = JSON.parse(body || "{}").text ?? "";
          return Promise.resolve(answer(null));
        }
        if (url.endsWith("read_text")) return Promise.resolve(answer(w.__clip));
        return Promise.reject(new Error(`the stand-in clipboard has no ${url}`));
      }
      return real(input, init);
    };
  });
}

export const editorText = (page: Page, editor = EDITOR) => page.eval((e2e, s) => e2e.cmText(s), editor);
export const selected = (page: Page, editor: string) =>
  page.eval((e2e, s) => {
    const { state } = e2e.cm(s);
    return state.sliceDoc(state.selection.main.from, state.selection.main.to);
  }, editor);

/** Where character `col` of line `line` (from 1) is drawn in a CodeMirror view. */
export const pointAt = (page: Page, editor: string, line: number, col: number) =>
  page.eval((e2e, s, line, col) => {
    const view = e2e.cm(s);
    const at = view.state.doc.line(line).from + col;
    const here = view.coordsAtPos(at, 1);
    const next = view.coordsAtPos(at + 1, -1);
    if (!here) throw new Error(`line ${line} isn't drawn`);
    // Left of the character's middle: dead on it goes to whichever side rounding picks.
    const wide = next && next.left > here.left ? next.left - here.left : 0;
    return { x: here.left + wide * 0.4, y: (here.top + here.bottom) / 2 };
  }, editor, line, col);

/** A mouse event at a point, sent to whatever is drawn there. */
export const mouseAt = (page: Page, type: string, at: { x: number; y: number }, init: MouseEventInit = {}) =>
  page.eval((e2e, type, at, init) => {
    const el = document.elementFromPoint(at.x, at.y);
    if (!el) throw new Error(`nothing at ${at.x}, ${at.y}`);
    e2e.mouse(el, type, { clientX: at.x, clientY: at.y, ...init });
  }, type, at, init);

/** Press, release and click at a point. */
export async function clickAt(page: Page, at: { x: number; y: number }, init: MouseEventInit = {}) {
  await mouseAt(page, "mousedown", at, { detail: 1, ...init });
  await mouseAt(page, "mouseup", at, { detail: 1, ...init });
  await mouseAt(page, "click", at, { detail: 1, ...init });
}
