// The side panel's Files page: its tree and menus, new files and folders,
// moving by drag, Finder's drops, the Trash, pinned tabs and Go to file; and
// the rail's project menu offering the project's own pictures as its icon.
//
// Files opened here are plain text where the language doesn't matter: a .go
// or .toml file has the app install its language server on first use.
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { demo, exists, git, read, settings, sleep, start, turn, until, write, type Page, type Started, type StartOptions } from "./harness/index.ts";

let s: Started | null = null;
afterEach(async () => {
  await s?.stop();
  s = null;
});

/** The app on the demo project, the Files page showing. */
async function files(options: StartOptions = {}): Promise<Started> {
  s = await start({ name: "files", ...options });
  await s.page.menu("show_files");
  await s.page.see(".tree .tree-row");
  return s;
}

/** The tree's rows, top to bottom: each name, and how deep it sits. */
const rows = (page: Page) =>
  page.eval(() => [...document.querySelectorAll<HTMLElement>(".tree .tree-row:not(.tree-new)")].map((r) => ({ name: r.querySelector(".line-text")?.textContent ?? "", depth: (parseInt(r.style.paddingLeft) - 8) / 14, open: r.getAttribute("aria-expanded") })));
const names = async (page: Page) => (await rows(page)).map((r) => r.name);

/** Do `how` to the tree's row named `name` (at `depth`, when the name shows twice). */
async function row(page: Page, name: string, how: "click" | "rightClick" | "hover" = "click", depth: number | null = null) {
  await page.wait(
    `the row ${name}`,
    (e2e, name, how, depth) => {
      const found = [...document.querySelectorAll<HTMLElement>(".tree .tree-row:not(.tree-new)")].find((r) => r.querySelector(".line-text")?.textContent === name && (depth == null || parseInt(r.style.paddingLeft) === 8 + depth * 14));
      if (!found) return false;
      e2e[how](found);
      return true;
    },
    [name, how, depth],
  );
}

/** Whether the row named `name` carries `attribute` (data-selected, data-lit, …). */
const rowHas = (page: Page, name: string, attribute: string) =>
  page.eval((_, name, attribute) => [...document.querySelectorAll<HTMLElement>(".tree .tree-row")].some((r) => r.querySelector(".line-text")?.textContent === name && r.hasAttribute(attribute)), name, attribute);

/** The open menu's items (not its submenu's). */
const MENU = '[role="menu"]:not(.submenu [role="menu"])';
const menuLabels = (page: Page) => page.texts(`${MENU} .menu-label`);
/** Wait for the open menu to be the one with these items (another may still be on its way out). */
async function menuIs(page: Page, labels: string[]) {
  let last: string[] = [];
  await until(`the menu ${labels.join(", ")}`, async () => (last = await menuLabels(page)).join("\n") === labels.join("\n"), 5000).catch(() => {});
  expect(last).toEqual(labels);
}
const subLabels = (page: Page) => page.texts(".submenu .menu-label");
const pick = (page: Page, label: string) => page.click(`${MENU} .menu-item`, label);
/** A press somewhere else: what closes a menu. */
const pressAway = (page: Page) => page.eval((e2e) => void e2e.mouse(e2e.need(".chat-main"), "pointerdown"));

/** The tab strip, in order. */
const tabs = (page: Page) =>
  page.eval(() => [...document.querySelectorAll<HTMLElement>(".tab-strip .tab")].map((t) => ({ name: t.querySelector(".tab-label")?.textContent ?? "", active: t.hasAttribute("data-active"), closes: !!t.querySelector(".tab-close") })));
const tabNames = async (page: Page) => (await tabs(page)).map((t) => t.name);
const activeTab = async (page: Page) => (await tabs(page)).find((t) => t.active)?.name;
/** The showing file's path as its header has it, from the project. */
const showing = (page: Page) => page.eval(() => document.querySelector('.pane[data-kind="file"]:not([hidden]) .pane-header-path')?.textContent ?? null);

/** Drag the row `from` by the pointer onto the row `to`, stopping over it for `over` before letting go. */
async function dragRow(page: Page, from: [string, number | null], to: [string, number | null], over?: () => Promise<void>) {
  await page.wait(
    `the rows ${from[0]} and ${to[0]}`,
    (e2e, from, to) => {
      const find = ([name, depth]: [string, number | null]) =>
        [...document.querySelectorAll<HTMLElement>(".tree .tree-row")].find((r) => r.querySelector(".line-text")?.textContent === name && (depth == null || parseInt(r.style.paddingLeft) === 8 + depth * 14));
      const [a, b] = [find(from), find(to)];
      if (!a || !b) return false;
      const move = (at: { clientX: number; clientY: number }) => document.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, pointerType: "mouse", buttons: 1, ...at }));
      e2e.mouse(a, "pointerdown");
      const start = e2e.at(a);
      move({ clientX: start.clientX, clientY: start.clientY + 8 });
      move(from[0] === to[0] && from[1] === to[1] ? { clientX: start.clientX + 4, clientY: start.clientY + 2 } : e2e.at(b));
      return true;
    },
    [from, to],
  );
  await over?.();
  await page.eval(
    (e2e, from, to) => {
      const name = from[0] === to[0] && from[1] === to[1] ? from : to;
      const found = [...document.querySelectorAll<HTMLElement>(".tree .tree-row")].find((r) => r.querySelector(".line-text")?.textContent === name[0] && (name[1] == null || parseInt(r.style.paddingLeft) === 8 + name[1] * 14))!;
      document.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, pointerType: "mouse", ...e2e.at(found) }));
    },
    from,
    to,
  );
}

/** Files from Finder over the page, as the webview is told of them (drops.ts):
 *  `over` the element, or dropped on it. No OS drag is made. */
async function finder(page: Page, type: "over" | "drop" | "leave", selector: string, text: string | null, paths: string[] = []) {
  await page.evalAsync(
    (e2e, type, selector, text, paths, label) => {
      const at = e2e.at(e2e.need(selector, text ?? undefined));
      // In points, as macOS gives them on any screen.
      const position = { x: at.clientX, y: at.clientY };
      return e2e.invoke("plugin:event|emit_to", { target: { kind: "Webview", label }, event: `tauri://drag-${type}`, payload: type === "leave" ? {} : type === "drop" ? { position, paths } : { position } });
    },
    type,
    selector,
    text,
    paths,
    page.label,
  );
}
/** Where Finder's files would land: the folder of the zone they're over. */
const landing = (page: Page) => page.eval(() => document.querySelector<HTMLElement>(".tree[data-drop-over], .tree [data-drop-over]")?.dataset.dir ?? null);

// Old: offers_other_editors
test("a file's header and a row's menu offer the editors on this machine", async () => {
  const { page } = await files({ before: (_, [project]) => write(path.join(project, "notes.txt"), "hi\n") });
  // Whatever this Mac has installed: the old test put stand-ins in, which the
  // interface has no seam for, so the menus are held to what the backend found.
  const editors = await page.invoke<{ list: { name: string; folders: boolean }[] }>("editors");
  const all = editors.list.map((e) => e.name);
  const forFolders = editors.list.filter((e) => e.folders).map((e) => e.name);
  const or = (list: string[]) => (list.length ? list : ["No editors found"]);

  // The header's button, right above the file.
  await row(page, "notes.txt");
  await page.click('.pane[data-kind="file"]:not([hidden]) .pane-header button', "Open with");
  await page.see(MENU);
  await menuIs(page, [...or(all), "Reveal in Finder"]);
  await page.key("escape");
  await page.gone(MENU);

  // A right-click on a file: Open with ▸ its editors, Reveal in Finder, and
  // since the project is a Git repository, its links.
  await row(page, "notes.txt", "rightClick");
  await page.see(MENU);
  await menuIs(page, ["New file…", "New folder…", "Open with", "Reveal in Finder", "Open in new window", "Pin tab", "Copy link", "Copy permalink", "Move to Trash"]);
  await page.hover(`${MENU} .menu-item`, "Open with");
  await page.see(".submenu .menu-item");
  expect(await subLabels(page)).toEqual(or(all));
  // The Files page is at the window's right edge: the submenu opens to the
  // menu's left rather than over it.
  await page.wait("the submenu to be placed", () => getComputedStyle(document.querySelector(".submenu")!).opacity !== "0");
  const [menu, sub] = await page.eval((_, m) => [document.querySelector(m)!, document.querySelector(".submenu")!].map((e) => e.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right })), MENU);
  expect(sub.right <= menu.left || sub.left >= menu.right, `the submenu covers its menu: ${JSON.stringify([menu, sub])}`).toBe(true);
  // A press elsewhere closes it.
  await pressAway(page);
  await page.gone(MENU);
  await page.gone(".submenu");

  // On a folder, only editors that open folders; and nothing about tabs or links.
  await row(page, "src", "rightClick");
  await page.see(MENU);
  await menuIs(page, ["New file…", "New folder…", "Open with", "Reveal in Finder", "Move to Trash"]);
  await page.hover(`${MENU} .menu-item`, "Open with");
  await page.see(".submenu .menu-item");
  expect(await subLabels(page)).toEqual(or(forFolders));
  await pressAway(page);
});

const FAVICON = (project: string) => {
  write(path.join(project, "index.html"), '<link rel="icon" href="/favicon.svg">');
  write(path.join(project, "public/favicon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
};
const TILE = '.rail-project[aria-label="demo"]';
const menuRows = (page: Page) => page.texts(`${MENU} .menu-item .menu-label, ${MENU} .menu-section > span`);

// Old: offers_icons_found_in_the_project
test("a project's menu offers the pictures in its files as its icon", async () => {
  s = await start({ name: "files", before: (_, [project]) => FAVICON(project) });
  const { page, project, config } = s;
  const favicon = path.join(project, "public/favicon.svg");
  const icon = async () => (await page.invoke<{ path: string | null; icon: string | null }[]>("projects")).find((p) => p.path === project)!.icon;

  await page.rightClick(TILE);
  await page.see(MENU);
  // Found while the menu is open, they show in it without reopening.
  await page.see(`${MENU} .menu-item`, "Favicon");
  const items = await menuRows(page);
  expect(items.slice(-3), JSON.stringify(items)).toEqual(["Icon", "Favicon", "Choose image…"]);
  expect(await page.text(`${MENU} .menu-item:has(.menu-image)`)).toContain("public/favicon.svg");

  // Picked, it's drawn on the rail and saved.
  await pick(page, "Favicon");
  await page.wait("the picture on the rail", (_, tile) => decodeURIComponent(document.querySelector<HTMLImageElement>(`${tile} img`)?.src ?? "").endsWith("/public/favicon.svg"), [TILE]);
  expect(await icon()).toBe(favicon);
  await until("the icon to be saved", () => settings(config).projects.some((p: any) => p.path === project && p.icon === favicon));

  // Picked, it can be put back to the initials.
  await page.rightClick(TILE);
  await page.see(`${MENU} .menu-item[aria-checked="true"]`, "Favicon");
  await page.click(`${MENU} .menu-section-action`, "Unset");
  await page.gone(`${TILE} img`);
  expect(await icon()).toBe(null);
  await until("the icon to be forgotten", () => settings(config).projects.every((p: any) => typeof p === "string" || !p.icon));
});

test("resting on a project shows its folders, two weeks of turns and its latest commits", async () => {
  s = await start({
    name: "files",
    before: (_, [project]) => {
      for (let i = 1; i <= 6; i++) git(project, "commit", "-q", "--allow-empty", "-m", i === 5 ? "fix(rail): change 5" : `change ${i}`);
    },
  });
  const { page, project } = s;
  const id = (await page.invoke<{ id: number; path: string | null }[]>("projects")).find((p) => p.path === project)!.id;
  await turn(page, project, "hello");
  await until("the turn to be counted", async () => (await page.invoke<{ days: number[] }>("project_glance", { project: id })).days.at(-1) === 1);

  await page.hover(TILE);
  await sleep(200);
  expect(await page.count(".project-card"), "it waits half a second").toBe(0);
  await page.see(".project-card-commit", "change 6");
  expect(await page.text(".project-card-name")).toBe("demo");
  // Its top is level with the icon's, once it has faded in.
  await sleep(300);
  const [card, icon] = await page.eval((_, tile) => [".project-tip", `${tile} .face-tab`].map((q) => document.querySelector(q)!.getBoundingClientRect().top), TILE);
  expect(card).toBeCloseTo(icon, 0);
  expect(await page.texts(".project-card-leaf")).toEqual(["demo"]);
  expect(await page.text(".project-card-label")).toContain("1 turn");
  expect(await page.count(".project-card-days span")).toBe(14);
  expect(await page.count(".project-card-days span:not([data-none])")).toBe(1);
  expect(await page.texts(".project-card-subject")).toEqual(["change 6", "fix(rail)change 5", "change 4", "change 3", "change 2"]);
  expect(await page.texts(".project-card-tag")).toEqual(["fix(rail)"]);
  await page.eval((e2e, tile) => e2e.unhover(tile), TILE);
  await page.gone(".project-card");
});

test("a project's card glides to the next project rested on", async () => {
  s = await start({ name: "files", projects: (base) => [demo(base), demo(base, "other")] });
  const { page } = s;
  await page.hover(TILE);
  await page.see(".project-card-name", "demo");
  await sleep(300);
  const seen = await page.evalAsync(async (e2e, tile) => {
    const card = document.querySelector<HTMLElement>(".project-tip")!;
    const top = () => card.getBoundingClientRect().top;
    const next = '.rail-project[aria-label="other"]';
    const from = top();
    e2e.unhover(tile);
    e2e.hover(next);
    const tops: number[] = [];
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 16));
      tops.push(top());
    }
    return { from, tops, to: document.querySelector(`${next} .face-tab`)!.getBoundingClientRect().top, same: card.isConnected, still: matchMedia("(prefers-reduced-motion: reduce)").matches };
  }, TILE);
  expect(seen.same, "one card, not a new one").toBe(true);
  expect(await page.text(".project-card-name")).toBe("other");
  expect(seen.tops.at(-1)).toBeCloseTo(seen.to, 0);
  const [low, high] = [Math.min(seen.from, seen.to) + 1, Math.max(seen.from, seen.to) - 1];
  if (!seen.still) expect(seen.tops.some((t) => t > low && t < high), JSON.stringify(seen)).toBe(true);
});

test("the rail's bar glides to the project picked", async () => {
  s = await start({ name: "files", projects: (base) => [demo(base), demo(base, "other")] });
  const { page } = s;
  const seen = await page.evalAsync(async () => {
    const bar = document.querySelector<HTMLElement>(".rail-active-bar")!;
    const top = () => bar.getBoundingClientRect().top;
    const from = top();
    const next = [...document.querySelectorAll<HTMLElement>(".rail-project:not([data-active])")].at(-1)!;
    next.click();
    const tops: number[] = [];
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 16));
      tops.push(top());
    }
    return { from, to: next.getBoundingClientRect().top + 11, tops, still: matchMedia("(prefers-reduced-motion: reduce)").matches };
  });
  expect(seen.tops.at(-1)).toBeCloseTo(seen.to, 0);
  const [low, high] = [Math.min(seen.from, seen.to) + 1, Math.max(seen.from, seen.to) - 1];
  if (!seen.still) expect(seen.tops.some((t) => t > low && t < high), JSON.stringify(seen)).toBe(true);
});

// Old: files_dragged_within_the_page_move
test("a row dragged within the page moves; a file from elsewhere is copied in", async () => {
  const { page, project, base } = await files({ before: (_, [project]) => fs.mkdirSync(path.join(project, "docs")) });
  const [file, into] = [path.join(project, "src/util.rs"), path.join(project, "docs")];
  await row(page, "src");
  await page.wait("src to open", () => [...document.querySelectorAll(".tree .line-text")].some((e) => e.textContent === "util.rs"));
  await dragRow(page, ["util.rs", 1], ["docs", 0]);
  await until("the file to move", () => !exists(file) && exists(path.join(into, "util.rs")));
  await page.wait("its row under docs", () => {
    const rows = [...document.querySelectorAll<HTMLElement>(".tree .tree-row")].map((r) => r.querySelector(".line-text")?.textContent);
    return rows[rows.indexOf("docs") + 1] === "util.rs";
  });

  // From elsewhere: copied in, the original left where it was.
  const outside = path.join(base, "notes.txt");
  write(outside, "hi");
  await finder(page, "drop", ".tree .tree-row", "docs", [outside]);
  await until("the copy", () => exists(path.join(into, "notes.txt")));
  expect(exists(outside), "copied, not moved").toBe(true);
  await page.see(".tree .tree-row", "notes.txt");
});

// Old: drags_files_into_folders
test("Finder's files land in the folder they're over, which opens when rested on", async () => {
  const { page, project, base } = await files();
  const src = path.join(project, "src");

  await finder(page, "over", ".tree .tree-row", "src");
  expect(await landing(page), "over a folder: into it").toBe(src);
  expect((await rows(page)).find((r) => r.name === "src")!.open, "not open yet").toBe("false");
  await page.wait("src to spring open", () => [...document.querySelectorAll(".tree .line-text")].some((e) => e.textContent === "util.rs"));

  await finder(page, "over", ".tree .tree-row", "util.rs");
  expect(await landing(page), "over a file: beside it").toBe(src);
  await finder(page, "over", ".tree .tree-row", "notes.go");
  expect(await landing(page), "a file at the top: the project").toBe(project);

  // Off the Files page altogether: nowhere.
  await finder(page, "over", ".rail");
  expect(await landing(page)).toBe(null);

  const outside = path.join(base, "dropped.txt");
  write(outside, "hi");
  await finder(page, "over", ".tree .tree-row", "main.rs");
  await finder(page, "drop", ".tree .tree-row", "main.rs", [outside]);
  expect(await page.count("[data-drop-over]"), "taken up by the drop").toBe(0);
  await until("the file beside main.rs", () => exists(path.join(src, "dropped.txt")));
  await page.see(".tree .tree-row", "dropped.txt");
});

// Old: makes_files_and_folders_from_the_files_page
test("new files and folders are named where they're asked for", async () => {
  const { page, project, base } = await files();
  const enter = async (name: string) => {
    await page.fill(".tree-input", name);
    await page.key("enter", ".tree-input");
  };

  // The header's plus, with no file showing: at the top of the project.
  await page.click('.side-heading button[aria-label="New file"]');
  await page.see(".tree-input");
  expect(await page.eval(() => document.querySelector(".tree")!.firstElementChild!.classList.contains("tree-new")), "the field is at the top").toBe(true);
  expect(await page.eval(() => document.activeElement?.classList.contains("tree-input")), "and takes the typing").toBe(true);
  await enter("ui/button.txt");
  const made = path.join(project, "ui/button.txt");
  await until("the file and its folder", () => fs.statSync(made, { throwIfNoEntry: false })?.isFile());
  await page.gone(".tree-input");
  await until("it to open", async () => (await activeTab(page)) === "button.txt");
  expect(await showing(page)).toBe("ui/button.txt");
  await until("its folder to be open in the tree, the file inside", async () => {
    const tree = await rows(page);
    return tree.find((r) => r.name === "ui")?.open === "true" && tree.find((r) => r.name === "button.txt")?.depth === 1;
  });

  // The same name again: nothing is replaced, and the field stays.
  write(made, "kept");
  await row(page, "ui", "rightClick");
  await pick(page, "New file…");
  await page.see(".tree-input");
  await enter("button.txt");
  await sleep(400);
  expect(await page.has(".tree-input"), "still asking").toBe(true);
  expect(read(made)).toBe("kept");
  // A name that climbs out of the folder isn't one.
  await enter("../../escape.txt");
  await sleep(400);
  expect(await page.has(".tree-input")).toBe(true);
  expect(exists(path.join(base, "escape.txt"))).toBe(false);
  expect(exists(path.join(project, "escape.txt"))).toBe(false);
  await page.key("escape", ".tree-input");
  await page.gone(".tree-input");

  // A folder, from a row's menu.
  await row(page, "src", "rightClick");
  await pick(page, "New folder…");
  await page.see('.tree-input[placeholder="Folder name"]');
  await enter("deep/er");
  await until("the folders", () => fs.statSync(path.join(project, "src/deep/er"), { throwIfNoEntry: false })?.isDirectory());
  await until("them to show open", async () => {
    const tree = await rows(page);
    return tree.find((r) => r.name === "deep")?.open === "true" && tree.find((r) => r.name === "er")?.open === "true";
  });
});

// Old: drags_a_file_to_another_folder
// Not carried over: unsaved text following the moved file (the editor's tests have unsaved edits).
test("a row dragged onto a folder moves there, and what's open follows", async () => {
  const { page, project } = await files({
    before: (_, [project]) => {
      fs.mkdirSync(path.join(project, "lib"));
      write(path.join(project, "notes.txt"), "remember the milk\n");
    },
  });
  const [from, to] = [path.join(project, "notes.txt"), path.join(project, "lib/notes.txt")];
  await row(page, "notes.txt");
  await until("its tab", async () => (await showing(page)) === "notes.txt");
  // The open tabs' list has taken its place above the tree, so the rows are where they'll stay.
  await page.see(".files-open .open-tab", "notes.txt");

  await dragRow(page, ["notes.txt", 0], ["lib", 0], async () => {
    expect(await rowHas(page, "lib", "data-lit"), "over a folder: into it").toBe(true);
  });
  await until("the file to move", () => exists(to) && !exists(from));
  await until("its tab to follow", async () => (await showing(page)) === "lib/notes.txt");
  expect((await tabNames(page)).filter((n) => n === "notes.txt"), "one tab, where it was").toHaveLength(1);
  expect(await page.eval((e2e) => e2e.cmText('.pane[data-kind="file"]:not([hidden])')), "still showing its lines").toBe("remember the milk\n");
  await until("the folder it landed in to open", async () => (await rows(page)).find((r) => r.name === "lib")?.open === "true");
  expect((await rows(page)).find((r) => r.name === "notes.txt")?.depth).toBe(1);

  // Dropped where it already is: nothing happens.
  await dragRow(page, ["notes.txt", 1], ["notes.txt", 1]);
  await sleep(300);
  expect(exists(to)).toBe(true);

  // A folder goes with what's inside.
  await row(page, "src");
  await page.wait("src to open", () => [...document.querySelectorAll(".tree .line-text")].some((e) => e.textContent === "util.rs"));
  await dragRow(page, ["lib", 0], ["src", 0]);
  const moved = path.join(project, "src/lib/notes.txt");
  await until("the folder to move whole", () => exists(moved) && !exists(path.join(project, "lib")));
  await until("the open file inside to follow", async () => (await showing(page)) === "src/lib/notes.txt");
  await until("the moved folder to stay open", async () => {
    const lib = (await rows(page)).find((r) => r.name === "lib");
    return lib?.depth === 1 && lib.open === "true";
  });

  // A name taken where it lands stays put.
  write(path.join(project, "util.rs"), "top");
  await row(page, "util.rs", "hover", 0);
  await dragRow(page, ["util.rs", 0], ["src", 0]);
  await page.seeText("Couldn't move");
  expect(read(path.join(project, "util.rs")), "nothing is replaced").toBe("top");
  expect(read(path.join(project, "src/util.rs"))).not.toBe("top");
});

// Old: trashes_files_from_the_files_page
// The files go to a Trash of the test's own (CHAT_TEST_TRASH_DIR), not the real one.
// Not carried over: asking to trash the project's own folder, which has no
// row to ask from when the project is one folder.
test("⌘ ⌫ sends the picked row to the Trash once confirmed, and closes what was open on it", async () => {
  const { page, project, base } = await files({
    before: (_, [project]) => {
      write(path.join(project, "notes.txt"), "x\n");
      write(path.join(project, "junk/inner.txt"), "y\n");
    },
  });
  const notes = path.join(project, "notes.txt");
  // A click picks the row and gives the page the keys; ⌘ ⌫ asks first.
  await row(page, "notes.txt");
  await until("its tab", async () => (await activeTab(page)) === "notes.txt");
  // The row stays picked as the first tab opens above the tree.
  await page.wait("the row to be picked", () => !!document.querySelector(".tree-row[data-selected]"));
  expect(await rowHas(page, "notes.txt", "data-selected")).toBe(true);
  const trash = async () => {
    await page.eval((e2e) => e2e.need(".tree").focus());
    await page.key("cmd+backspace", ".tree");
    await page.see(".dialog");
  };
  await trash();
  expect(await page.text(".dialog-title")).toBe("Move “notes.txt” to the Trash?");
  expect(exists(notes), "it asks before anything goes").toBe(true);
  await page.click(".dialog button", "Cancel");
  await page.gone(".dialog");
  expect(exists(notes), "Cancel keeps it").toBe(true);
  await trash();
  await page.click(".dialog button", "Move to Trash");
  await until("the file to go", () => !exists(notes));
  expect(exists(path.join(base, "trash/notes.txt")), "moved to the Trash, not deleted").toBe(true);
  await until("its tab to go", async () => !(await tabNames(page)).includes("notes.txt"));
  await until("its row to go", async () => !(await names(page)).includes("notes.txt"));
  expect(await page.count(".tree-row[data-selected]")).toBe(0);

  // A folder goes whole, with the tabs of what's inside.
  await row(page, "junk");
  await row(page, "inner.txt");
  await until("the file inside to open", async () => (await showing(page)) === "junk/inner.txt");
  await row(page, "junk", "rightClick");
  await pick(page, "Move to Trash");
  await page.see(".dialog");
  expect(await page.text(".dialog-detail")).toContain("Everything inside goes with it");
  await page.click(".dialog button", "Move to Trash");
  await until("the folder to go", () => !exists(path.join(project, "junk")));
  await until("the tab of what was inside to go", async () => (await tabNames(page)).length === 1);
  expect((await tabs(page))[0].active, "the chat shows").toBe(true);
  await until("its row to go", async () => !(await names(page)).includes("junk"));
});

// The tree is the same one with and without open tabs above it, so the row just clicked stays picked.
test("the first file opened from the tree stays picked", async () => {
  const { page } = await files({ before: (_, [project]) => write(path.join(project, "notes.txt"), "x\n") });
  await row(page, "notes.txt");
  await until("its tab", async () => (await activeTab(page)) === "notes.txt");
  await page.see(".files-split .tree .tree-row");
  await sleep(300);
  expect(await rowHas(page, "notes.txt", "data-selected")).toBe(true);
});

// Old: pins_files
test("a file pinned from the Files page sits beside the chat and survives closing", async () => {
  const { app, page, project } = await files({
    before: (_, [project]) => {
      for (const name of ["a.txt", "b.txt", "c.txt"]) write(path.join(project, name), `${name}\n`);
    },
  });
  const chat = (await tabNames(page))[0];
  await row(page, "a.txt");
  await until("a.txt to open", async () => (await activeTab(page)) === "a.txt");
  await row(page, "b.txt");
  await until("b.txt to open", async () => (await activeTab(page)) === "b.txt");
  expect(await tabNames(page)).toEqual([chat, "a.txt", "b.txt"]);

  // Pinning from the Files page moves the tab up beside the chat, and it stays shown.
  await row(page, "b.txt", "rightClick");
  await pick(page, "Pin tab");
  await until("b.txt beside the chat", async () => (await tabNames(page)).join() === [chat, "b.txt", "a.txt"].join());
  let strip = await tabs(page);
  expect(strip[1], "pinned, and still the one showing").toEqual({ name: "b.txt", active: true, closes: false });
  expect(strip[2].closes).toBe(true);
  expect(await page.texts(".files-pinned .open-tab .line-text"), "held above the other open tabs").toEqual(["b.txt"]);
  await row(page, "b.txt", "rightClick");
  expect(await menuLabels(page)).toContain("Unpin tab");
  await pressAway(page);
  await page.gone(MENU);

  // A pinned tab isn't closed with the rest, or on its own.
  await page.rightClick(".tab-strip .tab[data-chat]");
  await pick(page, "Close others");
  await until("the others to close", async () => (await tabNames(page)).join() === [chat, "b.txt"].join());
  await page.click(".tab-strip .tab", "b.txt");
  await page.menu("close_tab");
  await sleep(400);
  expect(await tabNames(page), "close leaves it be").toEqual([chat, "b.txt"]);

  // A file that isn't open opens pinned.
  await row(page, "c.txt", "rightClick");
  await pick(page, "Pin tab");
  await until("c.txt at the end of the pinned run", async () => (await tabNames(page)).join() === [chat, "b.txt", "c.txt"].join());
  expect((await tabs(page))[2].closes).toBe(false);

  // Unpinning lets it close again.
  await row(page, "b.txt", "rightClick");
  await pick(page, "Unpin tab");
  await page.see(".tab-strip .tab .tab-close");
  await page.eval((e2e) => e2e.click(e2e.need(".tab-strip .tab", "b.txt").querySelector<HTMLElement>(".tab-close")!));
  await until("b.txt to close", async () => !(await tabNames(page)).includes("b.txt"));

  // A pinned file can still move to a window of its own.
  const known = (await app.windows()).windows;
  await row(page, "c.txt", "rightClick");
  await pick(page, "Open in new window");
  const popped = await app.newWindow(known);
  await until("its tab to leave the main window", async () => !(await tabNames(page)).includes("c.txt"));
  await popped.seeText("c.txt");
  expect(exists(path.join(project, "c.txt"))).toBe(true);
});

// Old: finds_files_by_name
test("⌘ ⇧ O finds files by name", async () => {
  s = await start({ name: "files" });
  const { page } = s;
  const found = () => page.eval(() => [...document.querySelectorAll<HTMLElement>(".find-file-row")].map((r) => [r.querySelector(".line-text")?.textContent ?? "", r.querySelector(".line-detail")?.textContent ?? ""]));
  await page.key("cmd+shift+o", "body");
  // The side panel comes to its Files page, the field taking the typing.
  await page.see(".side-panel .find-file-input");
  expect(await page.text(".side-title")).toBe("Files");
  await page.wait("the field to take the keys", () => document.activeElement?.classList.contains("find-file-input"));
  await page.fill(".find-file-input", "util");
  await until("the name match first", async () => (await found())[0]?.join("/") === "util.rs/src");
  // Letters in order, not together: "smn" finds src/main.rs.
  await page.fill(".find-file-input", "smn");
  const names = await until("src/main.rs among what's found", async () => {
    const rows = await found();
    return rows.some(([name, dir]) => name === "main.rs" && dir === "src") && rows;
  });
  await page.key("down", ".find-file-input");
  await page.key("up", ".find-file-input");
  expect(await page.eval(() => document.querySelector(".find-file-row[data-selected]")?.getAttribute("data-row"))).toBe("0");
  await page.key("enter", ".find-file-input");
  await until("the first match to open", async () => (await activeTab(page)) === names[0][0]);
  // Escape gives the page back to the tree.
  if (await page.has(".find-file-input")) {
    await page.eval((e2e) => e2e.need(".find-file-input").focus());
    await page.key("escape", ".find-file-input");
  }
  await page.gone(".find-file-input");
  await page.see(".tree .tree-row");
});
