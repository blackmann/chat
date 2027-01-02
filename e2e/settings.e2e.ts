// Settings (a window of its own), the rail's usage widget, the dashboard,
// missions, adding projects, and the remote devices popover.
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { allow, projectsOf, send, settings, settled, sh, sleep, start, until, type Page, type Started } from "./harness/index.ts";

/** A click, then time for the popover to take it (a click just after one closed it counts as that close). */
async function clickBattery(page: Page) {
  await sleep(450);
  await page.click(".usage-battery");
}

describe("settings", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "settings" });
  });
  afterAll(() => s?.stop());

  const SEARCH = 'input[aria-label="Search settings"]';

  // Old: searches_and_closes_settings
  test("⌘ , opens settings in one window; it searches, folds and closes on Escape", async () => {
    const { app, page, config } = s;
    await page.menu("preferences");
    const prefs = await until("the settings window", async () => ((await app.windows()).webviews.includes("settings") ? app.page("settings") : null));
    await prefs.ready();
    await prefs.see(SEARCH);
    // ⌘ , again brings that window forward rather than opening another.
    await page.menu("preferences");
    await sleep(300);
    expect((await app.windows()).windows.sort()).toEqual(["main", "settings"]);
    expect(await prefs.eval((_, q) => document.activeElement === document.querySelector(q), SEARCH), "the search box takes the keys").toBe(true);

    // The matching row shows, from another section; the others don't.
    await prefs.fill(SEARCH, "indent");
    await prefs.see('.prefs-row[data-row="Indent guides"]');
    expect(await prefs.eval(() => [...document.querySelectorAll<HTMLElement>(".prefs-row")].map((r) => r.dataset.row))).toEqual(["Indent guides"]);

    // Folded (⌘ B, the menu's), the sidebar is its icons, which still pick a section.
    await prefs.menu("toggle_threads");
    await prefs.wait("the sidebar to fold", () => document.querySelector<HTMLElement>(".prefs-sidebar")?.style.width === "52px");
    await until("the fold to be saved", () => settings(config).settings_folded === true);
    expect(await prefs.has(SEARCH)).toBe(false);
    const right = await prefs.eval(() => document.querySelector('button[aria-label="Editor"]')!.getBoundingClientRect().right);
    expect(right, "the entry fits the folded sidebar").toBeLessThanOrEqual(52);
    await prefs.click('button[aria-label="Editor"]');
    await prefs.wait("the Editor section", () => document.querySelector(".prefs-title-text")?.textContent === "Editor");
    await prefs.click('.prefs-row[data-row="Tab width"] .prefs-choice', "8");
    await until("the tab width to be saved", () => settings(config).tab_width === 8);

    // The search's icon opens the sidebar again, with the box taking the keys.
    await prefs.click('button[aria-label="Search settings"]');
    await prefs.wait("the sidebar to open", () => document.querySelector<HTMLElement>(".prefs-sidebar")?.style.width === "212px");
    await prefs.see(SEARCH);
    await until("the unfold to be saved", () => !settings(config).settings_folded);

    await prefs.key("escape");
    await until("the settings window to close", async () => (await app.windows()).windows.join() === "main");
  });

  test("the interface font's weight is picked from a menu, and emphasis keeps a step over it", async () => {
    const { app, page, config } = s;
    await page.menu("preferences");
    const prefs = await until("the settings window", async () => ((await app.windows()).webviews.includes("settings") ? app.page("settings") : null));
    await prefs.ready();
    const weights = (p: Page) => p.eval(() => [document.body, document.querySelector(".prefs-row-title")].map((e) => e && getComputedStyle(e).fontWeight));
    await prefs.see('.prefs-row[data-row="Interface font weight"]');
    expect(await weights(prefs)).toEqual(["400", "500"]);

    const pick = async (name: string) => {
      await prefs.click('button[aria-label="Interface font weight"]');
      await prefs.click('[role="menuitemcheckbox"]', name);
    };
    await pick("Medium");
    await until("the weight to be saved", () => settings(config).ui_font_weight === 500);
    await until("the settings window to take it", async () => (await weights(prefs)).join() === "500,600");
    await until("the main window to take it", async () => (await weights(page))[0] === "500");

    await prefs.click("button", "Restore defaults");
    await until("the weight to be cleared", () => settings(config).ui_font_weight == null);
    await until("the default weight", async () => (await weights(prefs)).join() === "400,500");
    await prefs.key("escape");
    await until("the settings window to close", async () => (await app.windows()).windows.join() === "main");
  });

  // Part of old searches_and_closes_settings
  test("unfolding from the search icon puts the keys in the search box", async () => {
    const { app, page } = s;
    await page.menu("preferences");
    const prefs = await until("the settings window", async () => ((await app.windows()).webviews.includes("settings") ? app.page("settings") : null));
    await prefs.ready();
    await prefs.see(SEARCH);
    await prefs.menu("toggle_threads");
    await prefs.gone(SEARCH);
    await prefs.click('button[aria-label="Search settings"]');
    await prefs.see(SEARCH);
    await prefs.wait("the search box to take the keys", (_, q) => document.activeElement === document.querySelector(q), [SEARCH], 3000);
  });
});

describe("usage", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "usage" });
  });
  afterAll(() => s?.stop());

  // Old: opens_the_usage_widget
  test("the rail's battery opens the usage widget beside it", async () => {
    const { page, project } = s;
    // The agent is asked as its session opens, before anything is sent.
    await page.see('.usage-battery[aria-label^="5-hour limit · 58% left"]', undefined, 60_000);
    await send(page, "explain it");
    // The mock agent reports them again when a turn ends.
    await page.see('.usage-battery[aria-label^="5-hour limit · 48% left"]', undefined, 60_000);
    await settled(page, project);
    expect(await page.eval(() => document.querySelector(".usage-battery")!.getAttribute("aria-label"))).toMatch(/^5-hour limit · 48% left/);

    await clickBattery(page);
    await page.see('[data-testid="usage-popover"]');
    const at = await page.eval(() => ({
      pop: document.querySelector('[data-testid="usage-popover"]')!.getBoundingClientRect().left,
      battery: document.querySelector(".usage-battery")!.getBoundingClientRect().right,
      text: (document.querySelector('[data-testid="usage-popover"]') as HTMLElement).innerText,
    }));
    expect(at.pop, "it opens beside the rail").toBeGreaterThanOrEqual(at.battery);
    expect(at.text).toContain("Week");
    expect(at.text).toContain("28%");
    expect(at.text).toContain("52%");
    await clickBattery(page);
    await page.gone('[data-testid="usage-popover"]');
    await clickBattery(page);
    await page.see('[data-testid="usage-popover"]');
    await page.key("escape");
    await page.gone('[data-testid="usage-popover"]');
  });

  // Old: counts_turns_on_the_dashboard
  test("the dashboard counts a turn: tokens, cost, models, tools, lines and approvals", async () => {
    const { page, project } = s;
    // A second thread's turn, with an edit to allow; the first's "explain" turn counts too.
    await page.click('.threads-search button[aria-label="New thread"]');
    await page.gone(".chat-transcript");
    await send(page, "greet the user");
    await allow(page);
    await page.seeText("the build passes", ".chat-text", 60_000);
    await settled(page, project);

    await page.click(".brand");
    await page.see('[data-testid="dashboard"] .dash-figures', undefined, 30_000);
    expect(await page.has(".threads-panel"), "it's drawn in place of the threads").toBe(false);
    const text = await page.text('[data-testid="dashboard"]');
    expect(text).toContain("2 turns");
    expect(text).toContain("85k");
    expect(text).toContain("mock-large");
    expect(text).toContain("100% allowed · 0 denied");
    expect(text).toMatch(/Run\n1/);
    expect(text).toMatch(/\+3\n−1/);

    // The same numbers as the backend has them.
    const stats = await page.invoke<any>("usage_stats", { range: "month", reload: true });
    expect(stats.turns).toBe(2);
    expect(stats.tokens, "the mock agent's turns, cache included").toBe(85_000);
    expect(stats.models).toEqual([["mock-large", 1800]]);
    expect(stats.cost).toBeGreaterThan(0);
    expect(stats.tools.some((t: [string, number]) => t[0] === "Run" && t[1] >= 1), JSON.stringify(stats.tools)).toBe(true);
    expect(stats.weeks[stats.weeks.length - 1].adds).toBeGreaterThan(0);
    expect([stats.allowed, stats.denied]).toEqual([1, 0]);

    await page.click(".dash-range", "1y");
    await page.wait("the year to be picked", () => document.querySelector(".dash-range[data-on]")?.textContent === "1y");
    await page.seeText("2 turns", '[data-testid="dashboard"]');
    await page.eval(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.key("escape", "body");
    await page.gone('[data-testid="dashboard"]');
    await page.see(".threads-panel");
  });
});

describe("missions", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "missions", settings: { missions: true } });
  });
  afterAll(() => s?.stop());

  const MAIL = '[data-testid="mission-button"]';
  const CARD = '[data-testid="mission-card"]';
  const PIN = "4821";
  const label = (page: Page) => page.eval((_, m) => document.querySelector(m)?.getAttribute("aria-label") ?? null, MAIL);
  const sql = (config: string, query: string) => sh(config, "sqlite3", path.join(config, "chat.db"), query).trim();

  // Old: plays_a_pin_mission_from_the_rail
  test("a PIN mission is accepted, hidden, asked for after a turn, and missed twice", async () => {
    const { app, page, project, config } = s;
    await page.see(MAIL);
    expect(await label(page)).toBe("No missions");
    await page.eval((e2e, m) => e2e.click(m), MAIL);
    await sleep(200);
    expect(await page.has(CARD), "with no mission it does nothing").toBe(false);

    // Missions arrive by chance as turns end; this one is put in the mailbox while the app is closed.
    await app.quit();
    sql(config, `INSERT INTO missions (id, kind, pin, phase, wait_turns, turns_left, tries, created_at) VALUES (1, 'pin', '${PIN}', 'offered', 1, 1, 0, ${Date.now()});`);
    await app.relaunch();
    await page.see(MAIL);
    await until("the mission to be offered", async () => (await label(page)) === "A mission is waiting");

    await page.click(MAIL);
    await page.see(CARD);
    expect(await page.text(`${CARD} .mission-title`)).toBe("Memorize");
    const above = await page.eval(
      (_, m, c) => document.querySelector(c)!.getBoundingClientRect().bottom <= document.querySelector(m)!.getBoundingClientRect().top,
      MAIL,
      CARD,
    );
    expect(above, "the card opens above the icon").toBe(true);
    await page.click('[data-testid="mission-accept"]');
    await page.seeText("asks later", CARD);
    // Each digit has its time on show; then the card goes with them.
    await page.gone(CARD, undefined, 30_000);
    expect(await label(page)).toBe("Mission");

    // It asks after as many turns as it said it would wait: one.
    await send(page, "explain it");
    await settled(page, project);
    await until("the PIN to be asked for", async () => (await label(page)) === "Time to enter the PIN", 30_000);

    // Two wrong answers, typed.
    await page.click(MAIL);
    await page.seeText("Enter PIN", CARD);
    await page.seeText("1/2", CARD);
    const wrong = [...PIN].map((c) => (c === "0" ? "1" : "0"));
    for (const digit of wrong) await page.key(digit, CARD);
    await page.seeText("2/2", CARD);
    // The row shakes, then empties for the next try.
    await page.wait("the shake to end", (_, c) => document.querySelectorAll(`${c} .mission-strip .mission-digit`).length === 0, [CARD]);
    await sleep(450);
    for (const digit of wrong) await page.key(digit, CARD);
    await page.seeText("Missed", CARD);
    expect(await page.has(CARD), "the PIN is shown, not put away").toBe(true);
    await until("the digits to roll to the PIN", async () => (await page.text(`${CARD} .mission-strip`)).replace(/\s/g, "").includes("4") && (await page.text(`${CARD} .mission-foot`)).trim().startsWith("0"));

    // Saved as it ended.
    await until("the mission to be saved as missed", () => sql(config, "SELECT phase || ':' || solved FROM missions") === "done:0");

    // A click elsewhere puts it away and empties the mailbox.
    await page.eval((e2e) => e2e.click(".chat-main"));
    await page.gone(CARD);
    await until("the mailbox to empty", async () => (await label(page)) === "No missions");

    // Turned off, the icon goes.
    await page.invoke("update_settings", { patch: { missions: false } });
    await page.gone(MAIL);
  });
});

describe("adding projects", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "projects" });
  });
  afterAll(() => s?.stop());

  const shape = async (page: Page) => (await projectsOf(page)).map((p) => [p.name, p.path, p.folders]);
  const add = (page: Page, folders: string[], name?: string) => page.invoke<number>("add_project", { folders, name: name ?? null });
  const dir = (base: string, name: string) => {
    fs.mkdirSync(path.join(base, name), { recursive: true });
    return fs.realpathSync(path.join(base, name));
  };

  // Old: adds_a_project_from_the_rail
  test("the rail's plus opens the new project popover beside it; a project of two folders is added", async () => {
    const { page, base } = s;
    await page.click(".rail-add");
    await page.see(".new-project");
    const at = await page.eval(() => ({
      pop: document.querySelector(".new-project")!.getBoundingClientRect().left,
      plus: document.querySelector(".rail-add")!.getBoundingClientRect().right,
      focused: document.activeElement?.getAttribute("aria-label"),
      disabled: [...document.querySelectorAll<HTMLButtonElement>(".new-project button")].find((b) => b.textContent?.includes("Add project"))?.disabled,
    }));
    expect(at.pop, "it opens to the right of the button").toBeGreaterThanOrEqual(at.plus);
    expect(at.focused).toBe("Project name");
    expect(at.disabled, "nothing to add without a folder").toBe(true);
    // Enter with no folders adds nothing and leaves it open.
    await page.fill('.new-project input[aria-label="Project name"]', "Both");
    await page.key("enter", '.new-project input[aria-label="Project name"]');
    await sleep(200);
    expect(await page.has(".new-project")).toBe(true);
    expect((await projectsOf(page)).length).toBe(2);
    await page.key("escape");
    await page.gone(".new-project");
    // ⌘ O (the menu's Add Project…) opens it too.
    await page.menu("add_project");
    await page.see(".new-project");
    await page.key("escape");
    await page.gone(".new-project");

    // Folders only come from the system's folder picker, which the suite never opens: the
    // popover's own "Add project" is the `add_project` command, called here as it calls it.
    const [one, two] = [dir(base, "alpha"), dir(base, "beta")];
    const id = await add(page, [one, two], "Both");
    const made = (await projectsOf(page)).find((p) => p.id === id)!;
    expect([made.name, made.path, made.folders]).toEqual(["Both", one, [two]]);
    // It's on the rail, and shows when picked.
    await page.wait("the project on the rail", () => document.querySelectorAll(".rail-project").length === 3);
    await page.click('.rail-project[data-project-index="2"]');
    await page.wait("the project to show", () => document.querySelector(".title-project")?.textContent === "Both");
  });

  test.todo("the new project popover names the project after its first folder (folders come only from the native folder picker)");

  // Old: adding_an_existing_projects_folder_leaves_it_be
  test("adding a folder that's already a project's makes another project and leaves that one be", async () => {
    const { page, base, project } = s;
    const before = await shape(page);
    const other = dir(base, "other");
    const both = await add(page, [project, other], "Both again");
    let after = await shape(page);
    expect(after.slice(0, before.length), "the existing projects are untouched").toEqual(before);
    expect(after.length).toBe(before.length + 1);
    expect(after[after.length - 1]).toEqual(["Both again", project, [other]]);
    const all = await page.invoke<{ id: number; key: string; path: string }[]>("projects");
    const keys = all.filter((p) => p.path === project).map((p) => p.key);
    expect(new Set(keys).size, "the two don't share threads").toBe(keys.length);
    expect(keys.length).toBe(2);

    // Both folders already projects' main ones, as with a backend and a mobile app.
    await page.invoke("open_folder", { path: other });
    const count = (await shape(page)).length;
    const swapped = await add(page, [other, project]);
    expect((await shape(page)).length, "it is still added").toBe(count + 1);

    // The same main folder with the same others, in another order, is that project.
    const third = dir(base, "third");
    await page.invoke("add_folders", { project: swapped, folders: [third] });
    expect(await add(page, [other, third, project]), "it opens rather than adding again").toBe(swapped);
    expect((await shape(page)).length).toBe(count + 1);
    expect(await add(page, [third, other, project]), "another main folder is another project").not.toBe(swapped);
    expect((await shape(page)).length).toBe(count + 2);
    expect(both).not.toBe(swapped);
  });
});

describe("remote access", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "remote" });
  });
  afterAll(() => s?.stop());

  // Old: serves_a_paired_phone. What a paired phone is sent (pairing, projects, threads, turns,
  // uploads) is src-tauri/tests/remote.rs's test of the same name; here, only the popover.
  // Turning remote access on is left out: it binds an iroh endpoint and reaches its relays.
  test("the phone button opens the devices popover over the rail, off until turned on", async () => {
    const { page } = s;
    await page.click(".remote-button");
    await page.see('[data-testid="remote-popover"]');
    const at = await page.eval(() => ({
      pop: document.querySelector(".remote-popover")!.getBoundingClientRect().left,
      button: document.querySelector(".remote-button")!.getBoundingClientRect().right,
      on: document.querySelector('[data-testid="remote-popover"] [aria-label="Remote access"]')?.getAttribute("aria-checked"),
      text: (document.querySelector('[data-testid="remote-popover"]') as HTMLElement).innerText,
    }));
    expect(at.pop).toBeGreaterThanOrEqual(at.button);
    expect(at.on).not.toBe("true");
    expect(at.text).toContain("Remote access");
    expect(at.text).toContain("No phones paired yet.");
    expect(at.text).toContain("Pair device…");
    await page.click(".remote-button");
    await page.gone('[data-testid="remote-popover"]');
    await page.click(".remote-button");
    await page.see('[data-testid="remote-popover"]');
    await page.key("escape");
    await page.gone('[data-testid="remote-popover"]');
  });

  test.todo("pairing shows a QR code and the phone's code to compare (needs remote access on: a live iroh endpoint)");
});
