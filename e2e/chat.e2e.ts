// The chat: typing, a turn with its permission, questions, the transcript
// (a long one, find, comments, scroll places), the working list, a restart.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COMPOSER, allow, read, send, settled, sleep, start, threadsOf, turn, until, type Page, type Started } from "./harness/index.ts";

const CHAT = '.pane[data-kind="chat"]:not([hidden])';
const CONTENT = `${COMPOSER} .cm-content`;
const NEW_THREAD = '.threads-search button[aria-label="New thread"]';

/** A fresh thread, showing. */
async function newThread(page: Page) {
  await page.click(NEW_THREAD);
  await page.see(`${CHAT} .chat-empty`);
}

/** The draft's text, each chip as `#`. */
const draft = (page: Page) => page.eval((e2e, c) => e2e.cmText(c).replaceAll("\uFFFC", "#"), COMPOSER);
const composerFocused = (page: Page) => page.eval(() => !!document.activeElement?.closest(".composer-input"));
const focusComposer = (page: Page) => page.eval((e2e, c) => void e2e.cm(c).focus(), COMPOSER);
const blur = (page: Page) => page.eval(() => (document.activeElement as HTMLElement | null)?.blur());
const clearDraft = (page: Page) => page.eval((e2e, c) => e2e.cmSet(c, ""), COMPOSER);

/** Show the thread whose title starts with `title`. */
async function showThread(page: Page, title: string) {
  await page.click(".thread-row", title);
  await page.wait(`the thread ${title}`, (_, t) => (document.querySelector(".thread-row[data-active] .thread-title")?.textContent ?? "").startsWith(t), [title]);
}

/** Where the transcript is: its scroll offset, whether it's at its end, and the rows drawn. */
const place = (page: Page) =>
  page.eval(() => {
    const el = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!;
    const rows = [...el.querySelectorAll<HTMLElement>(".chat-row[data-row]")].map((r) => Number(r.dataset.row));
    return { top: el.scrollTop, atEnd: el.scrollTop + el.clientHeight >= el.scrollHeight - 2, drawn: rows.length, first: Math.min(...rows), last: Math.max(...rows) };
  });

const scrollTo = (page: Page, where: "top" | "end" | number) =>
  page.eval((_, where) => {
    const el = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!;
    // As a wheel turned back does: that lets go of the end before the view moves, so output arriving meanwhile doesn't pull it back.
    if (where !== "end") el.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true }));
    el.scrollTop = where === "top" ? 0 : where === "end" ? el.scrollHeight : where;
  }, where);

/** How strongly each edge of the transcript fades: 0 with nothing out of view there. */
const fades = (page: Page) =>
  page.eval(() => ["top", "bottom"].map((edge) => Number(getComputedStyle(document.querySelector(`.pane[data-kind="chat"]:not([hidden]) .chat-fade[data-edge="${edge}"]`)!).opacity)));

// ── The find bar ────────────────────────────────────────────────────────────

const FIND = '[data-testid="thread-find"]';
const seeCount = (page: Page, count: string) => page.wait(`the find bar to say ${count}`, (_, c) => document.querySelector(".chat-find-count")?.textContent === c, [count]);

/** The match that's lit: its text, its row's start, and whether it's inside the view. */
const currentMatch = (page: Page) =>
  page.eval(() => {
    const range = [...((CSS as any).highlights.get("chat-find-current") ?? [])][0] as Range | undefined;
    if (!range) return null;
    const box = range.getBoundingClientRect();
    const view = document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!.getBoundingClientRect();
    const row = (range.startContainer.parentElement ?? null)?.closest(".chat-row");
    return { text: range.toString(), row: (row?.textContent ?? "").slice(0, 60), shown: box.top >= view.top && box.bottom <= view.bottom };
  });

const shownMatch = (page: Page) =>
  until("the current match to be lit in view", async () => {
    const m = await currentMatch(page);
    return m?.shown ? m : null;
  });

/** Step, wait for the count, then for the lit match to be drawn in view. */
async function stepTo(page: Page, key: string, count: string) {
  await page.key(key, ".chat-find-input");
  await seeCount(page, count);
  return shownMatch(page);
}

const marks = (page: Page, name: string) => page.eval((_, name) => ((CSS as any).highlights.get(name)?.size ?? 0) as number, name);

// ────────────────────────────────────────────────────────────────────────────

describe("a turn", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "chat" });
  });
  afterAll(() => s?.stop());

  // Old: typing_fills_the_composer
  test("typing with nothing focused starts the message in the composer", async () => {
    const { page } = s;
    await blur(page);
    await page.key("h", "body");
    expect(await draft(page)).toBe("h");
    expect(await composerFocused(page), "the composer takes the cursor").toBe(true);

    // Pasting does the same, adding to what's there. The clipboard is one made
    // in the page from a copy in the composer, never the system's.
    await page.eval((e2e, c) => {
      const view = e2e.cm(c);
      e2e.key("cmd+a", view.contentDOM);
      const clip = new DataTransfer();
      view.contentDOM.dispatchEvent(new ClipboardEvent("copy", { clipboardData: clip, bubbles: true, cancelable: true }));
      view.dispatch({ selection: { anchor: view.state.doc.length } });
      view.contentDOM.blur();
      document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: clip, bubbles: true, cancelable: true }));
    }, COMPOSER);
    await page.wait("the paste to land", (e2e, c) => e2e.cmText(c) === "hh", [COMPOSER]);
    expect(await composerFocused(page)).toBe(true);

    // A right-click on the selected text opens the edit menu and keeps the selection.
    await page.key("cmd+a", CONTENT);
    await page.rightClick(`${COMPOSER} .cm-line`);
    await page.see(".menu-item", "Select All");
    expect(await page.texts(".menu-item")).toEqual(["Cut⌘X", "Copy⌘C", "Paste⌘V", "Select All⌘A"]);
    expect(await page.eval((e2e, c) => [e2e.cm(c).state.selection.main.from, e2e.cm(c).state.selection.main.to], COMPOSER), "the selection stays for the menu").toEqual([0, 2]);
    await page.key("escape");
    await page.gone(".menu-item");
    await clearDraft(page);
  });

  test("a message runs a turn that asks before it edits", async () => {
    const { page, project } = s;
    await send(page, "hello there");
    await page.seeText("hello there", ".chat-user");
    await page.see(".chat-permission[data-waiting]");
    expect((await threadsOf(page, project))[0].state).toBe("Waiting");
    await allow(page);
    await page.seeText("the build passes", ".chat-text");
    await settled(page, project);
    expect(await page.text(".thread-row[data-active] .thread-title")).toBe("hello there");
    expect(read(`${s.config}/settings.json`)).toContain("Mock");
  });

  // Old: a_failed_turn_is_tried_again
  test("a failed turn is tried again, by its button or by Enter", async () => {
    const { page, project } = s;
    await newThread(page);
    await send(page, "sign in");
    const asked = () => page.eval(() => [...document.querySelectorAll('.pane[data-kind="chat"]:not([hidden]) .chat-user')].filter((u) => (u.textContent ?? "").includes("sign in")).length);
    const failed = (times: number) =>
      until(`try ${times} to fail`, async () => (await asked()) === times && (await threadsOf(page, project)).find((t) => t.title === "sign in")?.state === "Failed" && (await page.has('[data-testid="retry-resend"]')));
    await failed(1);
    await page.seeText("isn't signed in", ".chat-transcript");
    // Old: threads_keep_their_scroll_place (its start): one that fits has nothing out of view, so neither edge fades.
    expect(await fades(page)).toEqual([0, 0]);
    await page.click('[data-testid="retry-resend"]');
    await failed(2);
    // Enter with nothing written sends it again too.
    expect(await draft(page)).toBe("");
    await page.key("enter", CONTENT);
    await failed(3);
  });

  // Old: panels_give_focus_back
  test("the find bar and the launcher take the keys, and give them back to the composer", async () => {
    const { page } = s;
    await focusComposer(page);
    expect(await composerFocused(page)).toBe(true);

    await page.key("cmd+f");
    await page.see(".chat-find-input");
    expect(await page.eval(() => document.activeElement?.className), "⌘ F takes the keys").toBe("chat-find-input");
    await page.key("escape");
    await page.gone(FIND);
    await page.wait("the composer to get the keys back", () => !!document.activeElement?.closest(".composer-input"));

    await page.key("cmd+k");
    await page.see(".launcher-input");
    expect(await page.eval(() => document.activeElement?.className), "⌘ K takes the keys").toBe("launcher-input");
    await page.key("escape");
    await page.gone(".launcher-input");
    await page.wait("the composer to get the keys back again", () => !!document.activeElement?.closest(".composer-input"));
  });

  // Old: drops_files_into_chat
  test("files dropped on the chat land in the composer as chips", async () => {
    const { page, project } = s;
    await newThread(page);
    // Finder's drag can't be made without the OS; what Tauri tells the page about one is sent instead.
    const dragEvent = (type: "over" | "drop", selector: string, paths: string[]) =>
      page.evalAsync(
        (e2e, label, type, selector, paths) => {
          const box = e2e.need(selector).getBoundingClientRect();
          // In points, as macOS gives them on any screen.
          const position = { x: box.left + box.width / 2, y: box.top + Math.min(box.height / 2, 40) };
          return e2e.invoke("plugin:event|emit_to", { target: { kind: "Webview", label }, event: `tauri://drag-${type}`, payload: type === "drop" ? { paths, position } : { position } });
        },
        page.label,
        type,
        selector,
        paths,
      );
    const chips = () => page.texts(`${COMPOSER} .composer-chip`);
    let n = 0;
    for (const [where, file] of [
      [`${CHAT} .chat-main`, "src/util.rs"],
      [`${CHAT} .composer`, "notes.go"],
    ]) {
      await blur(page);
      await dragEvent("over", where, []);
      await page.see(`${CHAT} .composer[data-drop]`);
      await dragEvent("drop", where, [`${project}/${file}`]);
      n += 1;
      await until(`the chip for ${file}`, async () => (await chips()).length === n);
      expect(await composerFocused(page), `a drop on ${where} lands in the composer`).toBe(true);
      expect(await page.has(`${CHAT} .composer[data-drop]`)).toBe(false);
    }
    expect(await chips()).toEqual(["util.rs", "notes.go"]);
    expect(await draft(page)).toBe("# # ");
    await clearDraft(page);
  });
});

describe("questions", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "ask" });
  });
  afterAll(() => s?.stop());

  const answers = (page: Page) => page.texts(`${CHAT} .chat-ask-answer`);

  // Old: answers_the_agents_questions
  test("a question card is answered by pointer", async () => {
    const { page } = s;
    await send(page, "ask me a question");
    await page.see(".chat-ask[data-waiting]");
    expect(await page.text(".chat-ask-message")).toBe("Which database?");
    // The card drew, and with it the input for the "Other" box.
    await page.see(".chat-ask-input input");
    await page.click(".chat-choice", "Redis");
    await page.see(".chat-choice[data-on]", "Redis");
    await page.fill(".chat-ask-input input", "for caching");
    await page.click(".chat-ask-buttons .chat-button", "Submit");
    await until("the answers to show", async () => (await answers(page)).length === 2);
    expect(await answers(page)).toEqual(["Database:Redis", "Other:for caching"]);
    expect(await page.has(".chat-ask[data-waiting]"), "a settled card lets go of its inputs").toBe(false);
    expect(await page.count(".chat-ask-input input")).toBe(0);
    // The agent read the answers.
    await page.seeText('"question_0": "Redis"', ".chat-text");
    await page.seeText("for caching", ".chat-text");
    await settled(page, s.project);
  });

  // Old: answers_the_agents_questions_from_the_keyboard
  test("a question card is answered from the keyboard, and Escape skips one", async () => {
    const { page, project } = s;
    await newThread(page);
    await send(page, "ask me a question");
    await page.see(".chat-ask[data-waiting]");
    await page.wait("the card to take the keys", () => !!document.activeElement?.matches(".chat-ask"));
    const here = () => page.texts(".chat-choice[data-here]");
    await until("the first choice to be the one the keys are on", async () => (await here())[0] === "PostgresRelational");

    await page.key("down");
    await until("the second choice", async () => (await here())[0] === "Redis");
    await page.key("space");
    await page.see(".chat-choice[data-on]", "Redis");
    expect(await page.texts(".chat-choice[data-on]")).toEqual(["Redis"]);

    // Tab moves into the "Other" box, where what's typed is the answer.
    await page.key("tab");
    await page.wait("the keys to be in the Other box", () => !!document.activeElement?.matches(".chat-ask-input input"));
    await page.fill(".chat-ask-input input", "for caching");
    await page.key("cmd+enter");
    await until("the answers to show", async () => (await answers(page)).length === 2);
    expect(await answers(page)).toEqual(["Database:Redis", "Other:for caching"]);
    await page.wait("the composer to get the keys back", () => !!document.activeElement?.closest(".composer-input"));

    // Escape skips, without also stopping the agent.
    await settled(page, project);
    await send(page, "another question");
    await page.wait("the second card to take the keys", () => !!document.activeElement?.matches(".chat-ask[data-waiting]"));
    await page.key("escape");
    await page.seeText("decline", ".chat-text");
    await settled(page, project);
    const said = await page.text(`${CHAT} .chat-transcript`);
    expect(said).toContain("Skipped");
    expect(said, "skipping isn't stopping").not.toContain("Stopped");
  });
});

describe("the scrubber", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "scrubber" });
  });
  afterAll(() => s?.stop());

  test("previews each message sent and goes to it, unless it's turned off", async () => {
    const { page } = s;
    const MARK = `${CHAT} .chat-scrubber-mark`;
    await send(page, "long one");
    await page.seeText("Paragraph 299", `${CHAT} .chat-text`, 30_000);
    await settled(page, s.project);
    for (const [i, message] of ["**long** two", "long three, with a good deal more to say, so that what the preview shows of it runs over several lines"].entries()) {
      await send(page, message);
      await until("its mark", async () => (await page.count(MARK)) === i + 2);
      await settled(page, s.project);
    }
    await until("the end to be followed", async () => (await place(page)).atEnd);
    expect(await page.count(MARK)).toBe(3);
    const current = () => page.eval((_, m) => [...document.querySelectorAll(m)].findIndex((el) => el.hasAttribute("data-current")), MARK);
    expect(await current(), "at the end, the last is the one read under").toBe(2);
    const middle = await page.eval((_, c) => {
      const box = (q: string) => document.querySelector(`${c} ${q}`)!.getBoundingClientRect();
      const [strip, view] = [box(".chat-scrubber"), box(".chat-transcript")];
      return { left: strip.left - view.left, off: Math.abs((strip.top + strip.bottom) / 2 - (view.top + view.bottom) / 2) };
    }, CHAT);
    expect(middle.left).toBe(0);
    expect(middle.off).toBeLessThan(1);

    const point = (type: string, i: number) =>
      page.eval(
        (_, m, type, i) => {
          const el = document.querySelectorAll(m)[i];
          const box = el.getBoundingClientRect();
          el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: box.left + 8, clientY: box.top + box.height / 2 }));
        },
        MARK,
        type,
        i,
      );
    await point("pointermove", 1);
    await page.see(`${CHAT} .chat-scrubber-text`, "long two");

    // To the next, the same preview eases to its place and size.
    const eased = await page.evalAsync(async (_, c, m) => {
      const el = document.querySelector<HTMLElement>(`${c} .chat-scrubber-preview`)!;
      const box = () => {
        const b = el.getBoundingClientRect();
        return [b.top + b.height / 2, b.width, b.height];
      };
      const from = box();
      const mark = document.querySelectorAll(m)[2].getBoundingClientRect();
      document.querySelectorAll(m)[2].dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: mark.left + 8, clientY: mark.top + mark.height / 2 }));
      const seen: number[][] = [];
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 16));
        seen.push(box());
      }
      return { from, seen, same: el.isConnected, mark: mark.top + mark.height / 2, still: matchMedia("(prefers-reduced-motion: reduce)").matches };
    }, CHAT, MARK);
    const to = eased.seen.at(-1)!;
    expect(eased.same).toBe(true);
    expect(Math.abs(to[0] - eased.mark), "level with its mark").toBeLessThan(1.5);
    for (const i of [0, 1, 2]) {
      expect(to[i], JSON.stringify(eased)).toBeGreaterThan(eased.from[i]);
      if (!eased.still) expect(eased.seen.some((b) => b[i] > eased.from[i] + 0.5 && b[i] < to[i] - 0.5), JSON.stringify(eased)).toBe(true);
    }

    /** How far below the transcript's top the message showing `text` is. */
    const below = (text: string) =>
      page.eval(
        (_, c, text) => {
          const row = [...document.querySelectorAll(`${c} .chat-user`)].find((el) => el.textContent!.includes(text));
          return row ? row.getBoundingClientRect().top - document.querySelector(`${c} .chat-scroller`)!.getBoundingClientRect().top : null;
        },
        CHAT,
        text,
      );
    // Gone to from afar, past rows never measured, it lands and stays there.
    for (const [i, text] of [[1, "long two"], [0, "long one"], [2, "long three"]] as const) {
      await point("pointerdown", i);
      await point("pointerup", i);
      await sleep(600);
      const at = await below(text);
      expect(at, text).not.toBe(null);
      expect(at!, text).toBeGreaterThanOrEqual(0);
      expect(at!, text).toBeLessThan(80);
      expect(await current()).toBe(i);
    }
    // Dragged, it goes through them.
    await point("pointerdown", 2);
    await point("pointermove", 0);
    await sleep(600);
    expect(await below("long one")).toBeLessThan(80);
    await point("pointerup", 0);

    await page.invoke("update_settings", { patch: { scrubber: false } });
    await page.gone(`${CHAT} .chat-scrubber`);
    await page.invoke("update_settings", { patch: { scrubber: null } });
    await page.see(`${CHAT} .chat-scrubber`);
  });
});

describe("the transcript", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "transcript" });
  });
  afterAll(() => s?.stop());

  /** A turn of some 900 blocks, seen through. */
  async function longTurn(page: Page, message: string) {
    await send(page, message);
    await page.seeText("Paragraph 299", `${CHAT} .chat-text`, 30_000);
    await settled(page, s.project);
  }

  const atEnd = (page: Page) => until("the end to be followed", async () => (await place(page)).atEnd);

  // Old: a_long_thread_lays_out_only_what_is_in_view
  test("a long thread draws only the rows in view, and find reaches the rest", async () => {
    const { page } = s;
    await longTurn(page, "long first");
    let at = await place(page);
    expect(at.atEnd, "it's left at its end").toBe(true);
    expect(at.last).toBeGreaterThan(500);
    expect(at.first, "the start isn't drawn").toBeGreaterThan(400);
    expect(at.drawn, "only what's in view is drawn").toBeLessThan(100);

    // Scrolled back to the start, that's what's drawn.
    await scrollTo(page, "top");
    await page.see('.chat-row[data-row="0"]');
    at = await place(page);
    expect(at.first).toBe(0);
    expect(at.last).toBeLessThan(200);

    // Back at the end, a new turn is followed as it streams in; scrolled back
    // while it does, more output doesn't move the view.
    await scrollTo(page, "end");
    await atEnd(page);
    await send(page, "long again");
    await page.seeText("long again", `${CHAT} .chat-user`);
    await scrollTo(page, "top");
    await settled(page, s.project);
    await sleep(300);
    at = await place(page);
    expect(at.top, "the view holds its place").toBe(0);
    expect(at.first).toBe(0);
    expect(at.last).toBeLessThan(200);

    // Find counts matches never drawn, and steps to them. From the end, none is in view: the first is current.
    await scrollTo(page, "end");
    await atEnd(page);
    await page.gone('.chat-row[data-row="0"]');
    await focusComposer(page);
    await page.key("cmd+f");
    await page.fill(".chat-find-input", "Paragraph 7:");
    await seeCount(page, "1 of 2");
    // The view goes to the match's row (that the match itself is lit is the next test's).
    const inView = () =>
      page.wait("the match's row to be in view", () => {
        const view = document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!.getBoundingClientRect();
        return [...document.querySelectorAll<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-row')].some((row) => {
          const box = row.getBoundingClientRect();
          return (row.textContent ?? "").includes("Paragraph 7:") && box.bottom > view.top && box.top < view.bottom;
        });
      });
    await inView();
    const top = (await place(page)).top;
    await page.key("enter", ".chat-find-input");
    await seeCount(page, "2 of 2");
    await until("the second turn's, further down", async () => (await place(page)).top > top + 1000);
    await page.key("enter", ".chat-find-input");
    await seeCount(page, "1 of 2");
    await until("the first again, wrapping", async () => Math.abs((await place(page)).top - top) < 400);
    // Matches in rows that were never drawn are counted too.
    await page.fill(".chat-find-input", "Paragraph 29");
    await page.wait("the count", () => /of 22$/.test(document.querySelector(".chat-find-count")?.textContent ?? ""));
    await page.key("escape", ".chat-find-input");
    await page.gone(FIND);
  });

  // Old: a_long_thread_lays_out_only_what_is_in_view
  test("a match in a row that was never drawn is lit once the view reaches it", async () => {
    const { page } = s;
    await scrollTo(page, "end");
    await atEnd(page);
    await focusComposer(page);
    await page.key("cmd+f");
    await page.fill(".chat-find-input", "Paragraph 7:");
    await seeCount(page, "1 of 2");
    try {
      await until("the current match to be lit in view", async () => ((await currentMatch(page))?.shown ? true : null), 4000);
      // A step to the other, a turn away, ends on it too.
      const first = (await place(page)).top;
      await page.key("enter", ".chat-find-input");
      await seeCount(page, "2 of 2");
      await until("the far match to be lit in view", async () => ((await currentMatch(page))?.shown && (await place(page)).top > first + 1000 ? true : null), 4000);
    } finally {
      await page.key("escape", ".chat-find-input");
    }
  });

  test("the thread stays put while a draft of several lines is typed", async () => {
    const { page, project } = s;
    await scrollTo(page, "end");
    await atEnd(page);
    await focusComposer(page);
    for (const chip of [false, true]) {
      await clearDraft(page);
      if (chip) {
        const at = await page.eval(() => {
          const r = document.querySelector('.pane[data-kind="chat"]:not([hidden]) .composer')!.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + 30 };
        });
        await page.evalAsync(
          (e2e, label, position, path) => e2e.invoke("plugin:event|emit_to", { target: { kind: "Webview", label }, event: "tauri://drag-drop", payload: { paths: [path], position } }).then(() => true),
          page.label,
          at,
          `${project}/src/util.rs`,
        );
        await page.see(`${COMPOSER} .composer-chip`);
      }
      const lines = () => page.eval((_, c) => document.querySelector(`${c} .cm-content`)!.getBoundingClientRect().height, COMPOSER);
      const one = await lines();
      for (let i = 0; i < 40 && (await lines()) < one * 1.5; i++) await page.type(COMPOSER, "words that ");
      expect(await lines(), "the draft wraps").toBeGreaterThan(one * 1.5);
      await sleep(200);
      // Read as each key is taken, before the next draw could put it right.
      const moved = await page.eval((e2e, c) => {
        const el = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!;
        return [..."on mac"].map((key) => {
          const top = el.scrollTop;
          e2e.cmType(c, key);
          return el.scrollTop - top;
        });
      }, COMPOSER);
      expect(moved, chip ? "with a chip" : "with words alone").toEqual([0, 0, 0, 0, 0, 0]);
    }
    await clearDraft(page);
  });

  test("a message sent glides the thread up from where it was, and ends at its end", async () => {
    const { page, project } = s;
    await scrollTo(page, "end");
    await page.wait("the end to be drawn", () => {
      const el = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-scroller')!;
      const footer = el.querySelector(".chat-column[data-footer]");
      return !!footer && Math.abs(footer.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom) < 2;
    });
    await page.eval(() => {
      const w = window as any;
      const rows = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .chat-rows')!;
      const all = rows.querySelectorAll<HTMLElement>(".chat-row[data-block]");
      const last = all[all.length - 1];
      const animate = rows.animate.bind(rows);
      w.__glide = { before: last.getBoundingClientRect().top, starts: [] as number[] };
      rows.animate = (...args) => {
        const a = animate(...args);
        w.__glide.starts.push(last.getBoundingClientRect().top);
        return a;
      };
      w.__glide.now = () => last.getBoundingClientRect().top;
    });
    await send(page, "explain it");
    const glide = await until("the thread to glide", async () => {
      const g = await page.eval(() => ({ before: (window as any).__glide.before as number, starts: (window as any).__glide.starts as number[] }));
      return g.starts.length ? g : null;
    });
    expect(Math.abs(glide.starts[0] - glide.before), "it starts from where it was drawn").toBeLessThan(3);
    await settled(page, project);
    await page.wait("the glide to end", () => !document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-rows')!.getAnimations().length);
    expect(await page.eval(() => (window as any).__glide.now() as number), "and moves up").toBeLessThan(glide.before - 20);
    expect((await place(page)).atEnd).toBe(true);
  });

  // Old: threads_keep_their_scroll_place
  test("threads keep their scroll place", async () => {
    const { page } = s;
    // The first, scrolled back a way.
    await scrollTo(page, 20_000);
    const left = await until("the scroll to settle", async () => {
      const a = await place(page);
      await sleep(150);
      const b = await place(page);
      return a.top === b.top && a.first === b.first && a.top > 0 ? b : null;
    });
    expect(left.atEnd).toBe(false);
    expect(left.last, "scrolled back from the end").toBeLessThan(900);
    const [above, below] = await fades(page);
    expect(above > 0 && below > 0, "both edges fade").toBe(true);

    // Away and back: the same place, not the end.
    await newThread(page);
    await longTurn(page, "long second");
    expect((await place(page)).atEnd, "the other is at its end").toBe(true);
    await showThread(page, "long first");
    const back = await until(
      "the first to come back where it was left",
      async () => {
        const at = await place(page);
        return Math.abs(at.top - left.top) <= 2 ? at : null;
      },
      5000,
    );
    expect(back.atEnd).toBe(false);
    expect(back.first).toBe(left.first);

    // The second was left at its end, so it still follows it.
    await showThread(page, "long second");
    await until("the second to show its end", async () => {
      const at = await place(page);
      return at.atEnd && at.last > 500;
    });
  });

  // Old: finds_text_in_the_thread
  test("⌘ F finds text in the thread, stepping through matches and wrapping", async () => {
    const { page, project } = s;
    await newThread(page);
    await send(page, "explain");
    await page.seeText("That is everything the strip does today.", `${CHAT} .chat-text`);
    await settled(page, project);
    // It shows its end; start from the top, where the first match is.
    await scrollTo(page, "top");
    await until("the top", async () => (await place(page)).top === 0);
    await focusComposer(page);
    await page.key("cmd+f");
    await page.see(FIND);
    expect(await page.eval(() => document.activeElement?.className), "⌘ F opens the bar, over the composer too").toBe("chat-find-input");
    // "The chat tab", "unless it is the chat", "returns to the chat": case doesn't matter.
    await page.fill(".chat-find-input", "CHAT");
    // It starts at the first match in view, which is the first of all unless the view has moved on.
    await page.wait("the count", () => / of 3$/.test(document.querySelector(".chat-find-count")?.textContent ?? ""));
    for (let n = 0; n < 3 && (await page.text(".chat-find-count")) !== "1 of 3"; n++) await page.key("enter", ".chat-find-input");
    await seeCount(page, "1 of 3");
    const first = await until("the first match", () => currentMatch(page));
    expect(first.text).toBe("chat");
    const far = await stepTo(page, "enter", "2 of 3");
    expect(far.shown, "the current match scrolls into view").toBe(true);
    await stepTo(page, "enter", "3 of 3");
    await stepTo(page, "enter", "1 of 3");
    await stepTo(page, "shift+enter", "3 of 3");
    expect(await marks(page, "chat-find"), "the other matches are marked").toBeGreaterThan(0);
    // ⌘ G steps from anywhere while the bar is open.
    await page.key("cmd+g", "body");
    await seeCount(page, "1 of 3");
    await page.fill(".chat-find-input", "no such words");
    await seeCount(page, "No matches");
    await page.key("escape", ".chat-find-input");
    await page.gone(FIND);
    expect((await marks(page, "chat-find")) + (await marks(page, "chat-find-current")), "the marks go with the bar").toBe(0);
    await page.wait("the composer to get the keys back", () => !!document.activeElement?.closest(".composer-input"));
  });

  const SCROLLER = `${CHAT} .chat-scroller`;
  const BOX = '[data-testid="comment-box"]';
  /** Pick "always sits first" in the essay, as a drag across it would. */
  async function pick(page: Page) {
    await scrollTo(page, "top");
    await page.seeText("always sits first", SCROLLER);
    expect(await page.eval((e2e, s) => e2e.selectText(s, "always sits first"), SCROLLER)).toBe(true);
    await page.see('[data-testid="add-selection"]');
  }

  // Old: comments_on_the_transcript
  test("text picked in the transcript is commented on, and stays marked", async () => {
    const { page, project } = s;
    await showThread(page, "explain");
    await pick(page);
    await page.key("cmd+l", "body");
    await page.see(BOX);
    expect(await marks(page, "chat-quote-live"), "what's commented on stays lit while it's written").toBeGreaterThan(0);
    expect(await marks(page, "chat-quote"), "unflagged as yet").toBe(0);
    // Empty, a click elsewhere lets it go.
    await page.click(SCROLLER);
    await page.gone(BOX);
    expect(await marks(page, "chat-quote-live")).toBe(0);

    // The floating button opens it too.
    await pick(page);
    await page.click('[data-testid="add-selection"]');
    await page.see(BOX);
    await page.fill("#chat-comment-text", "Faster");
    await page.click(SCROLLER);
    await sleep(200);
    expect(await page.has(BOX), "a written box stays").toBe(true);
    // Back in it, ↵ adds it.
    await page.click("#chat-comment-text");
    await page.key("enter", "#chat-comment-text");
    await page.gone(BOX);
    const chips = await page.texts(`${COMPOSER} .composer-chip`);
    expect(chips.length).toBe(1);
    expect(chips[0], "the chip shows what was picked").toContain("always");
    await page.wait("the quote to be marked", () => ((CSS as any).highlights.get("chat-quote")?.size ?? 0) > 0);
    await page.wait("its flag", () => (document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-flags')?.childElementCount ?? 0) > 0);
    // Hovered, the chip shows the quote and the comment.
    await page.hover(`${COMPOSER} .composer-chip`);
    await page.see(".composer-card-comment");
    expect(await page.text(".composer-card-comment")).toContain("Faster");
    expect(await page.text(".composer-card-quote")).toContain("always sits first");
    await page.eval((e2e, c) => e2e.unhover(`${c} .composer-chip`), COMPOSER);

    // Sent: the draft goes, and the message's chip keeps it marked.
    await page.key("enter", CONTENT);
    await page.see(`${CHAT} .chat-user .md-chip`);
    expect(await draft(page)).toBe("");
    await scrollTo(page, "top");
    await page.wait("the quote to still be marked once sent", () => !!document.querySelector('.chat-row[data-row="0"]') && ((CSS as any).highlights.get("chat-quote")?.size ?? 0) > 0);
    await allow(page);
    await settled(page, project);
  });

  // Old: comments_on_the_transcript. The box opens hidden until it's measured, and takes the keys once it shows.
  test("the comment box takes the keys as it opens", async () => {
    const { page } = s;
    await showThread(page, "explain");
    await pick(page);
    await page.key("cmd+l", "body");
    await page.see(BOX);
    await sleep(300);
    const focused = await page.eval(() => document.activeElement?.id ?? "");
    await page.eval(() => document.querySelector<HTMLElement>("#chat-comment-text")?.focus());
    await page.key("escape", "#chat-comment-text");
    await page.gone(BOX);
    expect(focused).toBe("chat-comment-text");
  });

  // Old: copies_text_selected_in_the_thread. The selection is the webview's own, and ⌘ C its
  // own copy onto the system clipboard, which the suite leaves alone: only the selection is checked.
  test("a paragraph in the thread can be selected", async () => {
    const { page } = s;
    await showThread(page, "explain");
    await scrollTo(page, "top");
    await page.seeText("always sits first", SCROLLER);
    const selected = await page.eval((_, s) => {
      const paragraph = [...document.querySelectorAll<HTMLElement>(`${s} .chat-text .md-p`)].find((p) => (p.textContent ?? "").includes("always sits first"))!;
      const style = getComputedStyle(paragraph) as any;
      getSelection()!.selectAllChildren(paragraph);
      const text = getSelection()!.toString();
      getSelection()!.removeAllRanges();
      return { text, selectable: String(style.webkitUserSelect ?? style.userSelect) };
    }, SCROLLER);
    expect(selected.selectable).not.toBe("none");
    expect(selected.text).toContain("The chat tab is pinned: it always sits first and has no close button.");
  });
});

describe("threads at work", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "working" });
  });
  afterAll(() => s?.stop());

  const LIST = ".working-popover";
  // The stand-in agent says a message back a word at a time: this one keeps it busy some eight seconds.
  const SLOW = Array(280).fill("a").join(" ");
  /** The animations running on the mark of the thread row titled `title`. */
  const turning = (page: Page, title: string) =>
    page.eval((e2e, title) => {
      const mark = e2e.need(".thread-row", title).querySelector(".thread-mark")!;
      return [mark, ...mark.querySelectorAll("*")].map((el) => getComputedStyle(el).animationName).filter((name) => name !== "none");
    }, title);

  // Old: working_threads_list_on_hover
  test("resting on the working mark lists the busy threads, the one waiting first", async () => {
    const { page, project } = s;
    await send(page, "asking");
    await page.see(".chat-permission[data-waiting]");
    await newThread(page);
    await send(page, SLOW);
    await until("one thread waiting and one running", async () => {
      const states = (await threadsOf(page, project)).map((t) => t.state);
      return states.includes("Waiting") && states.includes("Running");
    });
    await showThread(page, "asking");
    await page.see('.rail-working[aria-label="2 working"]');

    // Old: pulses_only_while_the_window_is_in_front (what's left of it, see the next test).
    expect(await turning(page, "a a a")).toEqual(["spin"]);

    expect(
      await page.eval((e2e) => {
        e2e.hover(".rail-working");
        return !!document.querySelector(".working-popover");
      }),
      "passing over doesn't open it at once",
    ).toBe(false);
    await page.see(LIST);
    expect(await page.texts(".working-heading")).toEqual(["Waiting for you", "Working"]);
    const titles = await page.texts(".working-title");
    expect(titles[0], "waiting threads come first").toBe("asking");
    expect(titles[1].startsWith("a a a")).toBe(true);
    expect(
      await page.eval(() => document.querySelector(".working-popover")!.getBoundingClientRect().left >= document.querySelector(".rail-working")!.getBoundingClientRect().right),
      "it opens beside the rail",
    ).toBe(true);

    // Into the list: it stays.
    await page.eval((e2e) => {
      e2e.hover(".working-row", "a a a");
      e2e.unhover(".rail-working");
    });
    await sleep(600);
    expect(await page.has(LIST), "the list stays with the pointer in it").toBe(true);

    // A click goes to the thread and closes the list.
    await page.click(".working-row", "a a a");
    await page.gone(LIST);
    await page.wait("the busy thread to show", () => (document.querySelector(".thread-row[data-active] .thread-title")?.textContent ?? "").startsWith("a a a"));

    // Open again, then move away: it waits a moment for the pointer to come back, then closes.
    await page.hover(".rail-working");
    await page.see(LIST);
    expect(
      await page.eval((e2e) => {
        e2e.unhover(".rail-working");
        return !!document.querySelector(".working-popover");
      }),
      "it waits for the pointer to come back",
    ).toBe(true);
    await page.gone(LIST, undefined, 3000);
  });

  // Old: pulses_only_while_the_window_is_in_front. The old app redrew itself to pulse and had to
  // stop behind other windows; here the marks are CSS animations, which the webview rests by
  // itself when it isn't shown. What's the app's to get right: nothing turns once the agent is done.
  test("a thread's mark turns only while its agent works", async () => {
    const { page, project } = s;
    await until("the slow turn to reach its permission", async () => (await threadsOf(page, project)).every((t) => t.state === "Waiting"), 40_000, 200);
    await until("nothing to turn while it waits on the person", async () => (await turning(page, "a a a")).length === 0);
    await showThread(page, "a a a");
    await allow(page);
    await page.seeText("the build passes", `${CHAT} .chat-text`);
    await showThread(page, "asking");
    await allow(page);
    await settled(page, project);
    await until("nothing to turn once the agents are done", async () => (await turning(page, "a a a")).length + (await turning(page, "asking")).length === 0);
    await page.gone(".rail-working");
  });
});

describe("after a restart", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "reopen" });
  });
  afterAll(() => s?.stop());

  // Old: threads_load_when_opened. Which threads are held in memory isn't the interface's to
  // see; what is: the one on show comes back with its transcript, and another's is read when opened.
  test("threads come back, each read in when it's opened", async () => {
    const { app, page, project } = s;
    await turn(page, project, "the older one");
    await newThread(page);
    await turn(page, project, "the newer one");
    await app.relaunch();
    await page.see(COMPOSER);
    await page.wait("the thread that was showing", () => document.querySelector(".thread-row[data-active] .thread-title")?.textContent === "the newer one");
    await page.seeText("You said: the newer one", `${CHAT} .chat-text`);
    expect(await page.texts(".thread-title")).toEqual(["the newer one", "the older one"]);

    await showThread(page, "the older one");
    await page.seeText("You said: the older one", `${CHAT} .chat-text`);
    expect(await page.text(`${CHAT} .chat-user .chat-bubble`)).toBe("the older one");
    // The agent's replay of the session isn't shown a second time.
    expect(await page.text(`${CHAT} .chat-transcript`)).not.toContain("REPLAYED");
    await showThread(page, "the newer one");
    await page.seeText("You said: the newer one", `${CHAT} .chat-text`);
  });
});
