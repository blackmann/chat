// Hand-offs as the person sees them: the card in the parent, the child in a
// tab of its own, its requests above the parent's composer, the count on the
// parent's row, and what stopping and restarting do to them. The stand-in
// agent hands off on "hand off: <task>" through Chat's own tool server.
import { afterEach, describe, expect, test } from "vitest";
import { COMPOSER, send, start, threadsOf, until, type Page, type Started } from "./harness/index.ts";
import { busy, byRow, caller, delegate, ended, fromChat, launch, sent, snapshot, texts, threadTitled, tool, waitRow, waitTask, type Snapshot } from "./harness/tools.ts";

let s: Started;
afterEach(async () => {
  await s?.stop();
});

const CHAT = '.pane[data-kind="chat"]:not([hidden])';
const CHILD = '.pane:not([hidden]) [data-testid="child-pane"]';

/** Send "hand off: <task>" and wait for the parent's turn to end with a child at work.
 *  `title` names the thread when this isn't its first message. */
async function handOff(page: Page, project: string, task: string, title = `hand off: ${task}`) {
  const before = title === `hand off: ${task}` ? 0 : (await snapshot(page, (await threadTitled(page, project, title)).id)).meta.tasks.length;
  await send(page, `hand off: ${task}`);
  const parent = await threadTitled(page, project, title);
  const snap = await until("the hand-off to start", async () => {
    const snap = await snapshot(page, parent.id);
    return snap.meta.tasks.length > before && !busy(snap) ? snap : null;
  }, 30_000, 100);
  return { parent, task: snap.meta.tasks[snap.meta.tasks.length - 1] };
}

const activeTab = (page: Page) => page.text(".tab[data-active] .tab-label");
const permission = (snap: Snapshot) => snap.blocks.flatMap((b) => (b.Permission ? [b.Permission] : []))[0];

describe("what the person sees", () => {
  // Old: a_message_from_another_thread_shows_who_sent_it_and_opens_it
  test("a message from another thread says who sent it, and opens that thread", async () => {
    s = await start({ name: "handoffs" });
    const { app, page, project } = s;
    const alpha = await caller(page, project, "plan it");
    const out = await tool(app, alpha.id, launch({ title: "Docs", message: "explain the docs" }));
    expect(out.ok, out.text).toBe(true);
    await page.click(".thread-row", "Docs");
    await page.see(`${CHAT} [data-testid="from-thread"]`);
    expect(await page.text(`${CHAT} [data-testid="from-thread"]`)).toContain("plan it");
    await page.click(`${CHAT} [data-testid="open-sender"]`);
    await page.wait("the sender to show", () => document.querySelector(".thread-row[data-active] .thread-title")?.textContent === "plan it");
  });

  // Old: a_child_card_opens_the_child_beside_the_parent
  test("a child's card opens the child in a tab beside the parent; with ⌘, in the chat", async () => {
    s = await start({ name: "handoffs" });
    const { page, project } = s;
    await handOff(page, project, "review parser");
    await page.click('[data-testid="child-card"]');
    await page.see(CHILD);
    expect(await activeTab(page), "the child opens in a tab").toBe("review parser");
    expect(await page.text(".tab[data-chat] .tab-label"), "the parent stays in the chat").toBe("hand off: review parser");
    await page.see(`${CHILD} [data-testid="child-composer"] .cm-content`);
    // ⌘-click shows the child in the chat instead.
    await page.click(".tab[data-chat]");
    await page.click(`${CHAT} [data-testid="child-card"]`, undefined, { metaKey: true });
    await page.wait("the child to show in the chat", () => document.querySelector(".tab[data-chat] .tab-label")?.textContent === "review parser");
    await page.see(`${CHAT} [data-testid="from-thread"]`);
  });

  // Old: a_finished_child_wakes_an_idle_parent, typing_in_a_child_tab_sends_to_the_child
  test("a finished child wakes its idle parent, and typing in the child's tab sends to the child", async () => {
    s = await start({ name: "handoffs" });
    const { page, project } = s;
    const { parent, task } = await handOff(page, project, "explain the parser");
    await waitTask(page, parent.row, task.id, "the child to finish", ended);
    const woken = await waitRow(page, parent.row, "the parent to be woken", (t) => fromChat(t).length > 0);
    const reply = texts(await byRow(page, task.child)).at(-1)!.trim();
    expect(fromChat(woken)).toEqual([`Delegated task ${task.id} (explain the parser) in child thread ${task.child} [completed]:\n${reply}`]);
    expect(woken.meta.tasks[0].delivery).toBe("delivered");
    // The parent's agent takes it up.
    await page.seeText("The hand-off came back: Delegated task", `${CHAT} .chat-text`);
    await waitRow(page, parent.row, "the parent to rest", (t) => !busy(t));

    await page.type(COMPOSER, "a draft of my own");
    await page.click(`${CHAT} [data-testid="child-card"]`);
    const composer = `${CHILD} [data-testid="child-composer"] .composer-input`;
    await send(page, "explain it again", composer);
    const child = await waitRow(page, task.child, "the message to reach the child", (t) => sent(t).length > 1);
    expect(sent(child).at(-1)).toEqual({ text: "explain it again", from: "Person" });
    expect(await page.eval((e2e, c) => e2e.cmText(c), '.pane[data-kind="chat"] .composer-input'), "the parent's composer is untouched").toBe("a draft of my own");
  });

  // Old: a_childs_approval_shows_above_the_parents_composer
  test("a child's approval shows above the parent's composer, and a question opens the child", async () => {
    s = await start({ name: "handoffs" });
    const { page, project } = s;
    const { task } = await handOff(page, project, "review parser");
    await page.see('[data-testid="child-approval"]');
    expect(await page.text('[data-testid="child-approval"]')).toContain("Edit src/main.rs");
    await page.click('[data-testid="child-allow"]');
    const answered = await waitRow(page, task.child, "the child to be answered", (t) => permission(t)?.chosen);
    expect(permission(answered).chosen, "answered in the child").toBe("Allow");
    await page.gone('[data-testid="child-allow"]');

    // A question can't be answered from a bar: it opens the child.
    const asking = await handOff(page, project, "a question for you", "hand off: review parser");
    await waitRow(page, asking.task.child, "the child to ask", (t) => t.meta.state === "Waiting");
    await page.click('[data-testid="open-child"]');
    await page.see(CHILD);
    expect(await activeTab(page)).toBe("a question for you");
    await page.see(`${CHILD} .chat-ask[data-waiting]`);
  });

  // Old: a_parent_row_says_how_many_children_run
  test("the parent's row says how many children run", async () => {
    s = await start({ name: "handoffs" });
    const { app, page, project } = s;
    const alpha = await caller(page, project, "plan it");
    await tool(app, alpha.id, delegate("review parser"));
    await tool(app, alpha.id, delegate("review the lexer"));
    await page.see(".thread-row[data-active] .thread-children", "2 running");
    expect((await threadsOf(page, project)).find((t) => t.id === alpha.id)!.children_running).toBe(2);
  });

  // Old: a_permission_answered_in_the_child_tab_answers_the_child
  test("a permission answered in the child's tab answers the child, not the parent", async () => {
    s = await start({ name: "handoffs" });
    const { app, page, project } = s;
    // The parent waits on a permission of its own.
    const alpha = await caller(page, project, "plan it");
    const out = await tool(app, alpha.id, delegate("review parser"));
    await waitRow(page, out.value.childThreadId, "the child to wait", (t) => t.meta.state === "Waiting");
    await page.click(`${CHAT} [data-testid="child-card"]`);
    await page.click(`${CHILD} [data-testid="permission-allow"]`);
    const child = await waitRow(page, out.value.childThreadId, "the child to be answered", (t) => permission(t)?.chosen);
    expect(permission(child).chosen).toBe("Allow");
    const parent = await snapshot(page, alpha.id);
    expect(permission(parent).chosen, "the parent's own request is left alone").toBeNull();
    expect(parent.meta.state).toBe("Waiting");
  });

  // Old: a_question_answered_in_the_child_tab_answers_the_child
  test("a question answered in the child's tab answers the child", async () => {
    s = await start({ name: "handoffs" });
    const { page, project } = s;
    const { task } = await handOff(page, project, "a question for you");
    await waitRow(page, task.child, "the child to ask", (t) => t.meta.state === "Waiting");
    await page.click('[data-testid="open-child"]');
    await page.click(`${CHILD} .chat-ask[data-waiting] .chat-choice`, "Redis");
    await page.click(`${CHILD} .chat-ask[data-waiting] .chat-ask-buttons .chat-button[data-primary]`);
    const child = await waitRow(page, task.child, "the child's question to be answered", (t) => t.blocks.some((b) => b.Ask && b.Ask.outcome !== null));
    expect(child.blocks.some((b) => b.Ask?.outcome !== null)).toBe(true);
    const said = await waitRow(page, task.child, "the child to say what it was told", (t) => texts(t).some((x) => x.includes("Answer:") && x.includes("Redis")));
    expect(texts(said).find((x) => x.includes("Answer:"))).toContain("Redis");
  });
});

describe("stopping and restarting", () => {
  // Old: stopping_the_parent_pauses_its_children_until_it_hears_from_the_person
  test("stopping the parent pauses its children until it hears from the person", async () => {
    s = await start({ name: "handoffs" });
    const { app, page, project } = s;
    const alpha = await caller(page, project, "plan it");
    const out = await tool(app, alpha.id, delegate("review parser"));
    const child = out.value.childThreadId as number;
    await waitRow(page, child, "the child to be at work", busy);
    await page.click(`${CHAT} .composer-round[aria-label="Stop"]`);
    await waitRow(page, child, "the child to stop", (t) => !busy(t));
    const paused = await waitTask(page, alpha.row, out.value.taskId, "the task to pause", (t) => t.status === "paused");
    expect(paused.delivery, "its result still to come").toBe("owed");
    const stopped = await waitRow(page, alpha.row, "the parent to stop", (t) => !busy(t));
    expect(fromChat(stopped), "the stopped parent isn't woken").toEqual([]);

    await send(page, "now explain the lexer too");
    await waitTask(page, alpha.row, out.value.taskId, "the task to go again", (t) => t.status === "running");
    const told = await waitRow(page, child, "the child to be told to carry on", (t) => sent(t).length > 1);
    expect(sent(told).at(-1)!.from, "by its parent").toEqual({ Thread: { id: alpha.row, title: "plan it" } });
  });

  // Old: owed_results_survive_a_restart, an_unloaded_parent_is_woken
  test("a hand-off cut off by quitting comes back stopped, and its parent, put away, is woken once", async () => {
    s = await start({ name: "handoffs" });
    const { app, page, project } = s;
    const { parent, task } = await handOff(page, project, "review parser");
    await waitRow(page, task.child, "the child to wait on its permission", (t) => t.meta.state === "Waiting");
    const said = texts(await byRow(page, task.child)).at(-1)!.trim();
    await app.relaunch();
    await page.see(COMPOSER);
    const back = await waitRow(page, parent.row, "the parent to be woken", (t) => fromChat(t).length > 0);
    const message = fromChat(back);
    expect(message, "woken once").toHaveLength(1);
    expect(message[0]).toContain(`in child thread ${task.child} [stopped]:\n${said}`);
    expect(sent(back)[0], "its earlier turns are back, with the result after them").toEqual({ text: "hand off: review parser", from: "Person" });
    expect(texts(back)[0]).toContain("Handed that to a review thread");
    const kept = back.meta.tasks.find((t) => t.id === task.id)!;
    expect([kept.status, kept.result, kept.delivery]).toEqual(["stopped", said, "delivered"]);
    // Not owed again the next time.
    await waitRow(page, parent.row, "the parent to rest", (t) => !busy(t));
    await app.relaunch();
    await page.see(COMPOSER);
    const again = await byRow(page, parent.row);
    expect(fromChat(again)).toHaveLength(1);
  });
});
