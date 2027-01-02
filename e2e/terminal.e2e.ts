// Terminal tabs: xterm.js over a real shell. What's typed goes in through the
// screen's own input (a paste into xterm's field, then its Enter key), so it
// takes the app's path to the pty; nothing here is an OS key.
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { App, cleanup, configFor, demo, projectsOf, start, tempDir, write, type Page, type Started } from "./harness/index.ts";

/** The terminal tab that's showing. */
const TERM = '.pane[data-kind="terminal"]:not([hidden])';

/** Open the project's terminal from the strip's button and wait for its shell's screen. */
async function openTerminal(page: Page) {
  await page.click('.tab-strip button[aria-label="Terminal"]');
  await page.see(`${TERM} .xterm-helper-textarea`);
}

/** Type a line into the shell that's showing and press Enter. */
async function typeLine(page: Page, line: string) {
  await page.eval(
    (e2e, term, text) => {
      const field = e2e.need(`${term} .xterm-helper-textarea`);
      const data = new DataTransfer();
      data.setData("text/plain", text);
      field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      e2e.key("enter", field);
    },
    TERM,
    line,
  );
}

/** Wait for a row that is exactly `text` (a command's output, not its echo on the prompt's line). */
const seeRow = (page: Page, text: string, timeout = 30_000) =>
  page.wait(`a row saying ${text}`, (_, term, t) => [...document.querySelectorAll(`${term} .xterm-rows > div`)].some((r) => (r.textContent ?? "").trim() === t), [TERM, text], timeout);

const terminalTabs = (page: Page) => page.eval(() => [...document.querySelectorAll<HTMLElement>(".tab")].filter((t) => (t.textContent ?? "").startsWith("Terminal")).map((t) => ({ label: t.textContent ?? "", active: t.dataset.active === "true" })));

describe("a terminal", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "terminal" });
    await openTerminal(s.page);
  });
  afterAll(() => s?.stop());

  // Old: scrolls_the_terminal_with_its_bar
  test("scrolls back through its history with the bar, and down again with the wheel", async () => {
    const { page } = s;
    // Enough output to scroll back through.
    await typeLine(page, "seq 1 500");
    await seeRow(page, "500");
    // It follows the output, and there's a bar once there's history.
    const bar = await page.wait("the bar's thumb", (e2e, term) => {
      const track = e2e.find(`${term} .scrollbar.vertical`);
      const thumb = track?.querySelector<HTMLElement>(".slider");
      if (!track || !thumb) return null;
      const [t, s] = [track.getBoundingClientRect(), thumb.getBoundingClientRect()];
      return s.height > 0 && s.height < t.height ? { track: t.height, top: s.top - t.top, height: s.height } : null;
    }, [TERM]);
    expect(bar.top + bar.height).toBeCloseTo(bar.track, 0);

    // The thumb starts at the bottom; drag it to the top.
    const drag = (to: "top" | "middle") =>
      page.eval(
        (e2e, term, to) => {
          const track = e2e.need(`${term} .scrollbar.vertical`);
          const thumb = track.querySelector<HTMLElement>(".slider")!;
          const [t, s] = [track.getBoundingClientRect(), thumb.getBoundingClientRect()];
          const x = s.left + s.width / 2;
          const pointer = (el: Element, type: string, y: number, buttons: number) =>
            el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }));
          if (to === "top") {
            pointer(thumb, "pointerdown", s.top + s.height / 2, 1);
            pointer(thumb, "pointermove", t.top - 200, 1);
            pointer(thumb, "pointerup", t.top - 200, 0);
          } else {
            // A press on the track's middle, not on the thumb.
            pointer(track, "pointerdown", t.top + t.height / 2, 1);
            pointer(track, "pointerup", t.top + t.height / 2, 0);
          }
        },
        TERM,
        to,
      );
    await drag("top");
    await page.wait("the top of the history", (e2e, term) => e2e.find(`${term} .scrollbar.vertical .slider`)!.getBoundingClientRect().top - e2e.find(`${term} .scrollbar.vertical`)!.getBoundingClientRect().top < 1, [TERM]);
    // The screen is redrawn a frame later: the first of the output, and none of its end.
    await page.wait("the start of the output", (_, term) => {
      const shown = [...document.querySelectorAll(`${term} .xterm-rows > div`)].map((r) => (r.textContent ?? "").trim());
      return !shown.includes("500") && shown.some((r) => r.includes("seq 1 500") || r === "1");
    }, [TERM]);

    // Pressing the track's middle goes about halfway.
    await drag("middle");
    const middle = await page.wait("somewhere in the middle", (_, term) => {
      const shown = [...document.querySelectorAll(`${term} .xterm-rows > div`)].map((r) => Number((r.textContent ?? "").trim())).filter((n) => n > 0);
      return shown.length > 5 && shown[0] > 1 && shown[shown.length - 1] < 500 ? shown[Math.floor(shown.length / 2)] : null;
    }, [TERM]);
    expect(middle / 500).toBeGreaterThan(0.3);
    expect(middle / 500).toBeLessThan(0.7);

    // Presses on the bar aren't the start of a selection in the terminal.
    expect(await page.eval((_, term) => document.querySelectorAll(`${term} .xterm-selection div`).length + (getSelection()?.toString().length ?? 0), TERM)).toBe(0);

    // The wheel still scrolls, down to the bottom.
    await page.eval((e2e, term) => {
      const screen = e2e.need(`${term} .xterm-scrollable-element`);
      const r = screen.getBoundingClientRect();
      screen.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 1_000_000, deltaMode: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
    }, TERM);
    await seeRow(page, "500");
    const end = await page.eval((e2e, term) => {
      const [t, s] = [e2e.need(`${term} .scrollbar.vertical`).getBoundingClientRect(), e2e.need(`${term} .scrollbar.vertical .slider`).getBoundingClientRect()];
      return t.bottom - s.bottom;
    }, TERM);
    expect(Math.abs(end)).toBeLessThan(1.5);
  });

  // Old: finds_in_the_terminal
  test("⌘ F over it finds in its output, ↵ steps through the matches and esc gives focus back", async () => {
    const { page } = s;
    await typeLine(page, "printf 'needle\\nhay\\nneedle\\n'");
    await seeRow(page, "hay");
    await page.key("cmd+f", `${TERM} .xterm-helper-textarea`);
    await page.see(`${TERM} .terminal-find input`);
    // The terminal's find, not the thread's.
    expect(await page.count('[data-testid="thread-find"]')).toBe(0);
    expect(await page.eval(() => document.activeElement?.closest(".terminal-find") != null)).toBe(true);
    await page.fill(`${TERM} .terminal-find input`, "needle");
    // The command line echoes it too: the output's two and that one.
    const count = (text: string) => {
      const found = / of (\d+)/.exec(text);
      return found ? Number(found[1]) : 0;
    };
    await page.wait("the matches", (_, term) => / of ([3-9]|\d\d)/.test(document.querySelector(`${term} .terminal-find-count`)?.textContent ?? ""), [TERM]);
    const at = await page.text(`${TERM} .terminal-find-count`);
    expect(count(at)).toBeGreaterThanOrEqual(3);
    await page.key("enter", `${TERM} .terminal-find input`);
    await page.wait("another match", (_, term, before) => document.querySelector(`${term} .terminal-find-count`)?.textContent !== before, [TERM, at]);
    expect(count(await page.text(`${TERM} .terminal-find-count`))).toBe(count(at));
    await page.key("escape", `${TERM} .terminal-find input`);
    await page.gone(`${TERM} .terminal-find`);
    expect(await page.eval(() => document.activeElement?.className)).toContain("xterm-helper-textarea");
  });
});

describe("terminals and folders", () => {
  let s: Started | undefined;
  afterEach(async () => {
    await s?.stop();
    s = undefined;
  });

  // Old: keeps_a_terminal_per_folder
  test("each folder of a project has its own terminal tab, and closing one leaves the other's shell running", async () => {
    // A project of two folders, as settings.json lists one.
    const base = tempDir("term-folders");
    const project = demo(base);
    const other = path.join(base, "other");
    fs.mkdirSync(other);
    const app = await App.launch({ config: configFor(base, [project], { projects: [{ path: project, folders: [other] }] }) });
    s = { app, page: app.main, base, project, projects: [project], config: path.join(base, "config"), stop: () => app.quit().then(() => cleanup(base)) };
    const { page } = s;
    await page.see(".composer-input .cm-content");

    // With two folders the button asks which.
    const openIn = async (folder: string) => {
      await page.click('.tab-strip button[aria-label="Terminal"]');
      await page.click('[role="menu"] .menu-item', folder);
      await page.gone('[role="menu"]');
      await page.see(`${TERM} .xterm-helper-textarea`);
    };
    await openIn("demo");
    await typeLine(page, "echo here-$(basename $PWD)");
    await seeRow(page, "here-demo");
    await openIn("other");
    await typeLine(page, "echo here-$(basename $PWD)");
    await seeRow(page, "here-other");
    // Asking for the first folder again goes back to its tab.
    await openIn("demo");
    expect(await terminalTabs(page)).toEqual([
      { label: "Terminaldemo", active: true },
      { label: "Terminalother", active: false },
    ]);
    expect(await page.count('.pane[data-kind="terminal"]')).toBe(2);
    await seeRow(page, "here-demo");

    // Terminals open pinned, which keeps them from closing.
    expect(await page.count(".tab[data-active] .tab-close")).toBe(0);
    await page.menu("close_tab");
    await page.wait("the close to have been turned down", () => true);
    expect((await terminalTabs(page)).length).toBe(2);
    await page.rightClick(".tab[data-active]");
    await page.click('[role="menu"] .menu-item', "Unpin");
    await page.see(".tab[data-active] .tab-close");
    await page.menu("close_tab");
    await page.wait("one terminal tab", () => [...document.querySelectorAll(".tab")].filter((t) => (t.textContent ?? "").startsWith("Terminal")).length === 1);
    const left = await terminalTabs(page);
    expect(left.length).toBe(1);
    // Alone again, it needn't say which folder it is: what's on its screen does, below.
    expect(await page.count('.pane[data-kind="terminal"]')).toBe(1);

    // The other's shell is as it was left, and still answers.
    await page.click(".tab", "Terminal");
    await seeRow(page, "here-other");
    await typeLine(page, "echo still-$((6 * 7))");
    await seeRow(page, "still-42");
  });

  // Old: opening_a_folder_from_the_terminal_adds_or_selects_its_project
  test("a folder opened with the app (`chat <folder>`) becomes a project once, and is the one shown", async () => {
    s = await start({ name: "term-open" });
    const { page, base } = s;
    const before = (await projectsOf(page)).length;
    const fresh = path.join(base, "fresh");
    fs.mkdirSync(fresh);
    // What startup.rs's open_paths does for a folder the app is handed (`chat .` goes through
    // macOS's open event, which only the OS can send): the folder becomes a project, and the
    // windows are told to show it.
    const open = (folder: string) =>
      page.evalAsync(async (e2e, folder) => {
        const project: number | null = await e2e.invoke("open_folder", { path: folder });
        if (project != null) await e2e.invoke("plugin:event|emit", { event: "open_paths", payload: [{ kind: "project", project }] });
        return project;
      }, folder);
    const shown = () => page.text(".title-project");
    const rail = () => page.count(".rail-project");

    const added = await open(fresh);
    expect(added).not.toBeNull();
    await page.wait("the new project to show", (e2e) => e2e.find(".title-project")?.textContent === "fresh");
    expect((await projectsOf(page)).length).toBe(before + 1);
    expect(await rail()).toBe(before + 1);
    expect((await projectsOf(page)).at(-1)).toMatchObject({ name: "fresh", path: fresh });
    expect(await page.eval(() => document.querySelector<HTMLElement>(".rail-project[data-active]")?.dataset.projectIndex)).toBe(String(before));

    // Another way of writing the same folder, as `chat .` and `chat ../fresh` would.
    expect(await open(path.join(fresh, "."))).toBe(added);
    expect(await open(`${base}/demo/../fresh`)).toBe(added);
    expect((await projectsOf(page)).length).toBe(before + 1);

    // From another project, it is selected again.
    await page.click('.rail-project[data-project-index="1"]');
    await page.wait("the demo project", (e2e) => e2e.find(".title-project")?.textContent === "demo");
    expect(await open(fresh)).toBe(added);
    await page.wait("the project to be selected again", (e2e) => e2e.find(".title-project")?.textContent === "fresh");

    // Not a folder: a file, and a path that is not there.
    write(path.join(fresh, "note.txt"), "hi");
    expect(await open(path.join(fresh, "note.txt"))).toBeNull();
    expect(await open(path.join(fresh, "missing"))).toBeNull();
    expect((await projectsOf(page)).length).toBe(before + 1);
    expect(await rail()).toBe(before + 1);
    expect(await shown()).toBe("fresh");
  });
});
