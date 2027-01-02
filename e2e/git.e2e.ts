// The Changes page: the commit box, a submodule's row, diff tabs that follow
// staging, a pull that stops on a conflict, and what a push offers after.
// Remotes are bare repositories beside the project; nothing leaves the machine.
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { COMPOSER, UTIL, git, read, sh, sleep, start, until, write, type Page, type Started } from "./harness/index.ts";

let s: Started | undefined;
afterEach(async () => {
  await s?.stop();
  s = undefined;
});

/** Show the Changes page and wait for the repository to be read. */
async function changes(page: Page) {
  if (!(await changesShowing(page))) await page.menu("show_changes");
  await page.wait("the Changes page", (e2e) => document.querySelector<HTMLElement>(".app")?.dataset.rightShown === "true" && e2e.visible(".git-page .commit-box"));
}

/** Whether the side panel is open on Changes (a closed panel keeps its page in the DOM). */
const changesShowing = (page: Page) =>
  page.eval((e2e) => document.querySelector<HTMLElement>(".app")?.dataset.rightShown === "true" && e2e.find(".side-title")?.textContent === "Changes" && e2e.visible(".git-page"));

/** The sync button at rest (no command running), saying what it would do. */
const syncSays = (page: Page, text: string, timeout = 30_000) =>
  page.wait(`the sync button to say ${text}`, (e2e, t) => {
    const b = e2e.find(".git-sync") as HTMLButtonElement | null;
    return !!b && !b.disabled && (b.textContent ?? "").replace(/\s+/g, " ").includes(t);
  }, [text], timeout);

const toasts = (page: Page) => page.texts(".toast .toast-title");

describe("the commit box", () => {
  // Old: commit_field_takes_typing_beside_the_chat
  test("the commit field takes the caret and the typing while the chat shows", async () => {
    s = await start({ name: "git-field" });
    const { page } = s;
    await changes(page);
    expect(await page.has('.pane[data-kind="chat"]:not([hidden])')).toBe(true);
    await page.click(".commit-field");
    expect(await page.eval(() => document.activeElement?.className)).toBe("commit-field");
    // A key pressed there is the field's: the window doesn't start a message with it.
    await page.key("f");
    await page.fill(".commit-field", "fix");
    expect(await page.eval(() => document.activeElement?.className)).toBe("commit-field");
    expect(await page.eval(() => document.querySelector<HTMLTextAreaElement>(".commit-field")!.value)).toBe("fix");
    expect(await page.eval((e2e, c) => e2e.cmText(c), COMPOSER)).toBe("");
  });

  // Old: commit_button_breathes_while_writing
  test("the write button pulses while the agent writes the message, then stops", async () => {
    s = await start({ name: "git-write", before: (_, [project]) => write(path.join(project, "change.txt"), "x") });
    const { page } = s;
    await changes(page);
    await page.click(".git-write");
    await page.see(".git-write[data-writing]");
    const animation = await page.eval(() => {
      const style = getComputedStyle(document.querySelector(".git-write .icon, .git-write svg")!);
      return { name: style.animationName, count: style.animationIterationCount, ms: parseFloat(style.animationDuration) * 1000 };
    });
    // A slow breath, drawn by the compositor: nothing redraws the page for it.
    expect(animation.name).toBe("git-writing");
    expect(animation.count).toBe("infinite");
    expect(animation.ms).toBeGreaterThanOrEqual(500);
    // The agent's answer lands in the field and the button comes to rest.
    await page.gone(".git-write[data-writing]", undefined, 30_000);
    expect(await page.eval(() => document.querySelector<HTMLTextAreaElement>(".commit-field")!.value.length)).toBeGreaterThan(0);
    expect(await page.eval(() => getComputedStyle(document.querySelector(".git-write .icon, .git-write svg")!).animationName)).toBe("none");
  });
});

describe("a submodule", () => {
  // Old: submodule_opens_from_its_row
  test("shows as one row in its parent, and opens from it as a repository of its own", async () => {
    const own = (dir: string, ...args: string[]) => sh(dir, "git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", "-c", "commit.gpgsign=false", ...args);
    s = await start({
      name: "git-sub",
      before: (base, [project]) => {
        const source = path.join(base, "kit-source");
        write(path.join(source, "lib.rs"), "one\n");
        own(source, "init", "-q", "-b", "main");
        own(source, "add", ".");
        own(source, "commit", "-qm", "one");
        own(project, "submodule", "add", "-q", source, "kit");
        own(project, "commit", "-qm", "kit");
        // A new commit in the submodule, checked out detached as `submodule update` leaves it.
        const kit = path.join(project, "kit");
        write(path.join(kit, "lib.rs"), "two\n");
        own(kit, "commit", "-qam", "two");
        own(kit, "checkout", "-q", "--detach");
        // A branch too long for the summary's row.
        own(project, "checkout", "-qb", "someone/a-branch-with-a-name-far-too-long-for-the-menu");
      },
    });
    const { page, project } = s;
    await changes(page);
    await page.see('.git-row[data-submodule="kit"]');
    expect(await page.text('.git-row[data-submodule="kit"] .git-note')).toContain("1 new commit");

    // The long branch gives way: it stays inside the summary's row. The stash button is over the commit box.
    const row = await page.eval(() => {
      const box = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
      };
      return { summary: box(".git-summary"), branch: box(".git-summary .git-branch"), stash: box('.git-totals [aria-label="Stash changes"]'), commit: box(".commit-box") };
    });
    expect(row.branch.right).toBeLessThanOrEqual(row.summary.right + 0.5);
    expect(row.stash.right).toBeLessThanOrEqual(row.commit.right + 0.5);
    expect(row.stash.bottom).toBeLessThanOrEqual(row.commit.top + 0.5);
    expect(row.branch.width).toBeGreaterThanOrEqual(60);

    // One project folder, but a submodule: the repository menu shows, listing both.
    await page.click(".git-repo");
    await page.see('[role="menu"] .menu-label', "demo");
    const labels = await page.eval(() => [...document.querySelectorAll<HTMLElement>('[role="menu"] .menu-label')].map((l) => ({ text: l.textContent, width: l.getBoundingClientRect().width })));
    expect(labels.map((l) => l.text)).toEqual(expect.arrayContaining(["demo", "kit"]));
    expect(labels.find((l) => l.text === "demo")!.width).toBeGreaterThanOrEqual(24);
    await page.key("escape", '[role="menu"]');
    await page.gone('[role="menu"]');

    // The row opens the submodule, whose detached HEAD offers the branch already there.
    await page.click('.git-row[data-submodule="kit"]');
    await page.wait("the submodule's page", (e2e) => e2e.find(".git-repo .git-picker-name")?.textContent === "kit");
    await page.see(".git-detached", "Detached HEAD");
    await page.click(".git-detached button", "Check out main");
    await page.gone(".git-detached");
    expect(await page.text(".git-summary .git-branch")).toContain("main");
    expect(sh(path.join(project, "kit"), "git", "symbolic-ref", "--short", "HEAD").trim()).toBe("main");
  });
});

describe("the list of changes", () => {
  test("dissolves at each end with more past it, also for sections that come later", async () => {
    s = await start({ name: "git-fades" });
    const { page, project } = s;
    await changes(page);
    await page.see(".git-row", "main.rs");
    const fades = () =>
      page.eval(() => {
        const list = document.querySelector(".git-list")!;
        const v = list.querySelector(".scroll-area-viewport")!;
        const fade = (edge: string) => {
          const el = list.querySelector<HTMLElement>(`.scroll-fade[data-edge="${edge}"]`)!;
          return { height: Math.round(el.getBoundingClientRect().height), opacity: getComputedStyle(el).opacity };
        };
        return { top: fade("top"), bottom: fade("bottom"), over: v.scrollHeight - v.clientHeight };
      });
    const scroll = (top: number) => page.eval((_, top) => void (document.querySelector(".git-list .scroll-area-viewport")!.scrollTop = top), top);

    const sections = (titles: string) => page.wait(`the sections ${titles}`, (_, t) => [...document.querySelectorAll(".git-section-title")].map((e) => e.textContent).join() === t, [titles], 30_000);

    for (let i = 0; i < 60; i++) write(path.join(project, `many/file-${i}.txt`), "x\n");
    sh(project, "git", "add", "-A");
    await sections("Staged");
    await until("the list to overflow", async () => (await fades()).over > 200);
    await scroll(100_000);
    await until("the end to show whole", async () => { const { height, opacity } = (await fades()).bottom; return height === 0 || opacity === "0"; });

    // Scrolled to the end, an Unstaged section comes in below: there's more now, though nobody scrolled.
    for (let i = 0; i < 20; i++) write(path.join(project, `later/file-${i}.txt`), "x\n");
    await sections("Staged,Unstaged");
    await sleep(300);
    expect((await fades()).bottom).toEqual({ height: 24, opacity: "1" });

    // Right at the list's end: any higher and a strip of rows shows whole under it.
    expect(await page.eval(() => document.querySelector(".git-list")!.getBoundingClientRect().bottom - document.querySelector('.git-list .scroll-fade[data-edge="bottom"]')!.getBoundingClientRect().bottom)).toBe(0);

    // A little way in the fade is short, never see-through at the edge, which would cut rows off.
    await scroll(8);
    await sleep(300);
    expect((await fades()).top).toEqual({ height: 8, opacity: "1" });
    await scroll(0);
    await until("the top to show whole", async () => (await fades()).top.height === 0);
  });
});

describe("diff tabs", () => {
  // Old: change_tabs_follow_staging
  test("a change's tab follows it from unstaged to staged and back", async () => {
    s = await start({ name: "git-follow" });
    const { page, project } = s;
    await changes(page);
    await page.click(".git-row", "main.rs");
    await page.see(".git-tab-title", "Unstaged");
    await page.see('.pane[data-kind="git_diff"]:not([hidden]) .cm-content');
    const tabs = await page.count(".tab");

    for (const staged of [true, false]) {
      // Staged behind the app's back, as an agent or a shell would.
      if (staged) sh(project, "git", "add", "src/main.rs");
      else sh(project, "git", "reset", "-q", "src/main.rs");
      await page.see('.pane[data-kind="git_diff"]:not([hidden]) .git-tab-title', staged ? "Staged · HEAD → Index" : "Unstaged · Index → Working tree", 30_000);
      expect(await page.count(".tab")).toBe(tabs);
      expect(await page.text(".tab[data-active] .tab-label")).toBe("main.rs");
      // The diff is drawn on its new side, not a note that nothing is there.
      await page.seeText("again", '.pane[data-kind="git_diff"]:not([hidden]) .cm-content');
      expect(await page.text('.pane[data-kind="git_diff"]:not([hidden])')).not.toContain("Nothing ");
      await page.see(`.git-section-title`, staged ? "Staged" : "Unstaged");
    }
  });

  test("a diff's tab behind another follows staging too, and joins the other side's tab", async () => {
    s = await start({ name: "git-follow-behind" });
    const { page, project } = s;
    const file = path.join(project, "src/main.rs");
    const diffTabs = () => page.eval(() => [...document.querySelectorAll<HTMLElement>(".tab")].filter((t) => t.querySelector(".tab-label")?.textContent === "main.rs").map((t) => t.dataset.stale !== undefined));
    await changes(page);
    await page.click(".git-row", "main.rs");
    await page.see(".git-tab-title", "Unstaged");

    // Behind the chat: staged whole, its tab isn't struck out, and shows the staged side.
    await page.click(".tab[data-chat]");
    await page.gone('.pane[data-kind="git_diff"]');
    sh(project, "git", "add", "src/main.rs");
    await page.see(".git-section-title", "Staged", 30_000);
    await until("the tab to be current", async () => JSON.stringify(await diffTabs()) === "[false]");
    expect(await page.has('.pane[data-kind="chat"]:not([hidden])')).toBe(true);
    await page.click(".tab", "main.rs");
    await page.see(".git-tab-title", "Staged · HEAD → Index");

    // More edits, so both sides have a tab; staging those leaves the staged one alone, showing.
    write(file, read(file) + "\n// more\n");
    await page.see(".git-section-title", "Unstaged", 30_000);
    await page.eval(() => [...document.querySelectorAll<HTMLElement>(".git-row")].filter((r) => r.textContent?.includes("main.rs")).at(-1)!.click());
    await page.see(".git-tab-title", "Unstaged · Index → Working tree");
    expect(await diffTabs()).toEqual([false, false]);
    sh(project, "git", "add", "src/main.rs");
    await page.see(".git-tab-title", "Staged · HEAD → Index", 30_000);
    expect(await diffTabs()).toEqual([false]);

    // Committed, nothing is left on either side: that is out of date.
    git(project, "commit", "-qm", "done");
    await until("the tab to be struck out", async () => JSON.stringify(await diffTabs()) === "[true]", 30_000);
  });
});

describe("syncing", () => {
  // Old: syncs_and_settles_conflicts
  test("a pull that stops on a conflict is settled from the Changes page and pushed", async () => {
    let remote = "";
    s = await start({
      name: "git-sync",
      before: (base, [project]) => {
        // A remote the project pushed to, which someone else has since pushed
        // a change to the line the project changes too.
        remote = path.join(base, "remote.git");
        const other = path.join(base, "other");
        git(base, "init", "-q", "--bare", "-b", "main", "remote.git");
        git(project, "remote", "add", "origin", remote);
        git(project, "config", "pull.rebase", "false");
        git(project, "push", "-q", "-u", "origin", "HEAD");
        git(base, "clone", "-q", remote, "other");
        write(path.join(other, "src/util.rs"), UTIL.replace("x * 2", "x + x"));
        git(other, "commit", "-qam", "theirs");
        git(other, "push", "-q");
        write(path.join(project, "src/util.rs"), UTIL.replace("x * 2", "2 * x"));
        git(project, "commit", "-qm", "mine", "src/util.rs");
      },
    });
    const { page, project } = s;
    const util = path.join(project, "src/util.rs");
    await changes(page);
    // Nobody asked for a fetch: the button learns of their commit by itself, and offers to sync.
    await syncSays(page, "Sync", 45_000);
    expect(await page.text(".git-sync-count")).toBe("1↓ 1↑");
    await page.click(".git-sync");
    await page.see(".toast .toast-title", "stopped on conflicts", 30_000);
    await page.see(".git-section-title[data-conflicts]");
    expect(read(util)).toContain("<<<<<<<");
    // The Changes page, already up, stays up (`s.side == Side::Changes` in the old test).
    await sleep(500);
    expect(await page.eval(() => document.querySelector<HTMLElement>(".app")?.dataset.rightShown)).toBe("true");

    // The conflicted file opens as its conflicts, each with both sides.
    await page.click(".git-row", "util.rs");
    await page.see(".git-tab-title", "Conflict · 1 to settle");
    const sides = await page.eval(() => [...document.querySelectorAll<HTMLElement>(".conflict-row[data-region]")].map((r) => [r.dataset.region, r.querySelector(".conflict-text")?.textContent?.trim() ?? ""]));
    expect(sides.some(([region, text]) => region === "current" && text === "2 * x")).toBe(true);
    expect(sides.some(([region, text]) => region === "incoming" && text === "x + x")).toBe(true);
    await page.click(".conflict-action", "Accept Incoming Change");
    await until("their side to be written", () => read(util).replace(/\r\n/g, "\n") === UTIL.replace("x * 2", "x + x"));
    await page.see(".git-tab-title", "settled, not yet marked resolved");
    await page.gone(".conflict-actions");

    await page.click(".git-tab-head button", "Mark resolved");
    await page.gone(".git-section-title[data-conflicts]", undefined, 30_000);
    // The merge is committed from the box.
    if (!(await page.eval(() => document.querySelector<HTMLTextAreaElement>(".commit-field")!.value.trim()))) await page.fill(".commit-field", "merge theirs");
    await page.wait("the commit button to be free", () => !document.querySelector<HTMLButtonElement>(".git-commit")!.disabled);
    await page.click(".git-commit");
    await until("the merge to finish", () => sh(project, "git", "rev-list", "--count", "--merges", "HEAD").trim() === "1" && !sh(project, "git", "status", "--porcelain=v2", "--branch").includes("\nu "), 30_000);

    // With nothing left to pull, the same button pushes.
    await syncSays(page, "Push");
    expect(await page.text(".git-sync-count")).toContain("2");
    await page.eval((e2e) => document.querySelectorAll<HTMLElement>(".toast .toast-close").forEach((b) => e2e.click(b)));
    await page.click(".git-sync");
    await until("the push", () => sh(remote, "git", "rev-parse", "main").trim() === sh(project, "git", "rev-parse", "HEAD").trim(), 30_000);
    await page.gone(".git-sync-count");
    // Only the stopped pull complained.
    expect((await toasts(page)).filter((t) => /failed|stopped/.test(t)).length).toBeLessThanOrEqual(1);
  });


  // Old: offers_a_pull_request_after_a_push
  test("a push off the main branch offers its pull request; a push of main offers nothing", async () => {
    let remote = "";
    s = await start({
      name: "git-pr",
      before: (base, [project]) => {
        // A remote with a web home to link to (a name that resolves nowhere), and a folder that takes the pushes.
        remote = path.join(base, "remote.git");
        git(base, "init", "-q", "--bare", "-b", "main", "remote.git");
        git(project, "branch", "-M", "main");
        git(project, "remote", "add", "origin", "https://github.invalid/o/r.git");
        git(project, "remote", "set-url", "--push", "origin", remote);
      },
    });
    const { page, project } = s;
    await changes(page);
    await syncSays(page, "Pu");
    await page.click(".git-sync");
    await until("the first push", () => sh(remote, "git", "branch", "--list", "main").includes("main"), 30_000);
    await until("an upstream", () => sh(project, "git", "rev-parse", "--abbrev-ref", "main@{upstream}").trim() === "origin/main", 30_000);
    await page.wait("the push to be over", (e2e) => !(e2e.find(".git-sync")?.textContent ?? "").includes("…"));
    expect((await toasts(page)).filter((t) => t.startsWith("Pushed"))).toEqual([]);

    // A branch made from the switcher, and a commit on it.
    await page.click(".git-summary .git-branch");
    await page.fill('[role="menu"] input', "feat/x");
    await page.click('[role="menu"] .menu-item', 'Create branch "feat/x"');
    await page.wait("the new branch", (e2e) => (e2e.find(".git-summary .git-branch")?.textContent ?? "").includes("feat/x"), [], 30_000);
    git(project, "commit", "-qam", "more");
    await syncSays(page, "Pu", 30_000);
    await page.click(".git-sync");
    await page.see(".toast .toast-title", "Pushed feat/x", 30_000);
    expect(sh(remote, "git", "branch", "--list", "feat/x")).toContain("feat/x");
    await page.see(".toast .toast-actions button", "Create pull request");
    // Its button opens the page in the browser, so it's left alone: the push's
    // own answer says where it would go (pushing again changes nothing).
    const done = await page.invoke<{ pull_request: { url: string; branch: string } | null }>("git_operate", { folder: project, operation: { kind: "push" } });
    expect(done.pull_request?.url).toBe("https://github.invalid/o/r/compare/main...feat/x?expand=1");
  });
});
