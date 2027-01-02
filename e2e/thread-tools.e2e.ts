// Chat's thread tools (thread_list, thread_send, thread_launch, delegate_task
// …), called over the socket agents' tool servers use, from a thread really
// mid-turn in the running app. The happy path of list / read / send / wait /
// delegate / task_status is in src-tauri/tests/state.rs and isn't repeated.
import { afterEach, describe, expect, test } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { allow, projectId, projectsOf, send, settings, sleep, start, tempDir, cleanup, threadsOf, until, type Started } from "./harness/index.ts";
import {
  PLAIN_AGENT,
  busy,
  byRow,
  caller,
  callerIn,
  setMode,
  standIns,
  threadTitled,
  delegate,
  ended,
  finished,
  fromChat,
  idOf,
  launch,
  list,
  newThread,
  readCall,
  sendCall,
  sent,
  snapshot,
  texts,
  tool,
  waitRow,
  waitTask,
} from "./harness/tools.ts";

let s: Started;
afterEach(async () => {
  await s?.stop();
});

/** Beta, whose turn has finished, and Alpha, mid-turn (and showing). */
async function scene(options: Parameters<typeof start>[0] = {}) {
  s = await start({ name: "tools", ...options });
  const beta = await finished(s.page, s.project, "explain the docs");
  const alpha = await caller(s.page, s.project, "plan it", true);
  return { ...s, alpha, beta };
}

describe("reading threads", () => {
  // Old: lists_searches_and_reads_threads
  test("lists, searches and reads the project's threads", async () => {
    const { app, page, alpha, beta } = await scene();
    const handed = await tool(app, alpha.id, delegate("review parser"));
    expect(handed.ok, handed.text).toBe(true);
    const child = handed.value.childThreadId as number;

    const listed = await tool(app, alpha.id, list());
    expect(listed.ok, listed.text).toBe(true);
    const titles = listed.value.threads.map((t: any) => t.title);
    expect(titles).toContain("plan it");
    expect(titles).toContain("explain the docs");
    expect(titles).not.toContain("review parser");
    expect(listed.value.currentThreadId).toBe(alpha.row);
    const all = await tool(app, alpha.id, list({ include_children: true }));
    const kid = all.value.threads.find((t: any) => t.id === child);
    expect(kid, "the child, when asked for").toBeTruthy();
    expect(kid.parentThreadId).toBe(alpha.row);
    const done = all.value.threads.find((t: any) => t.id === beta.row);
    expect(done.status).toBe("finished");

    const found = await tool(app, alpha.id, { call: "search", query: "bottom border", limit: 10 });
    expect(found.ok, found.text).toBe(true);
    expect(found.value.matches).toHaveLength(1);
    expect(found.value.matches[0].threadId).toBe(beta.row);
    expect(found.value.matches[0].source).toBe("assistant");
    expect(found.value.matches[0].snippet).toContain("bottom border");

    const one = await tool(app, alpha.id, readCall(beta.row, { limit: 1 }));
    expect(one.ok, one.text).toBe(true);
    expect(one.value.items).toHaveLength(1);
    expect(one.value.items[0].text, "newest first").toContain("How the tab strip works");
    expect(one.value.items[0].textTruncated, "a long message is cut").toBe(true);
    expect(one.value.hasMore).toBe(true);
    const brief = await tool(app, alpha.id, readCall(beta.row, { view: "brief" }));
    expect(brief.value.brief).toContain("**User:** explain the docs");
    void page;
  });
});

describe("sending to threads", () => {
  // Old: a_busy_thread_queues_and_steer_on_idle_is_refused
  test("a steer to an idle thread is refused, and a busy thread queues", async () => {
    const { app, page, alpha, beta } = await scene();
    const refused = await tool(app, alpha.id, sendCall(beta.row, "go", "steer"));
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain("no running turn");
    // A turn that waits on its permission: busy until answered.
    const started = await tool(app, alpha.id, sendCall(beta.row, "make a change"));
    expect(started.value.delivery).toBe("started");
    await waitRow(page, beta.row, "beta to be busy", busy);
    const queued = await tool(app, alpha.id, sendCall(beta.row, "after that", "queue"));
    expect(queued.ok, queued.text).toBe(true);
    expect(queued.value.delivery).toBe("queued");
    expect((await byRow(page, beta.row)).meta.queued).toHaveLength(1);
  });

  // Old: sends_are_refused_where_they_should_be
  test("sends are refused from a thread at rest, to itself, to nowhere, across projects and up in mode", async () => {
    s = await start({ name: "tools" });
    const { app, page, project } = s;
    // A thread in another project (Chats, first on the rail).
    await page.click('.rail-project[data-project-index="0"]');
    await page.wait("the chats project to show", () => document.querySelector(".title-project")?.textContent === "Chats");
    const chats = (await projectsOf(page))[0];
    await send(page, "explain elsewhere");
    const elsewhere = await until("a thread saved in Chats", async () => (await page.invoke<any[]>("threads", { project: chats.id })).find((t) => t.row != null));
    await page.click('.rail-project[data-project-index="1"]');
    await page.wait("the project to show", () => document.querySelector(".title-project")?.textContent === "demo");

    const beta = await finished(page, project, "explain the docs");
    const alpha = await caller(page, project, "plan it", true);

    // Not mid-turn: a stale session can't act.
    const stale = await tool(app, beta.id, sendCall(alpha.row, "hi"));
    expect(stale.ok).toBe(false);
    expect(stale.text).toContain("mid-turn");
    const self = await tool(app, alpha.id, sendCall(alpha.row, "hi"));
    expect(self.ok).toBe(false);
    expect(self.text).toContain("itself");
    const nowhere = await tool(app, alpha.id, sendCall(999_999, "hi"));
    expect(nowhere.ok).toBe(false);
    expect(nowhere.text).toContain("No thread");
    const across = await tool(app, alpha.id, sendCall(elsewhere.row, "hi"));
    expect(across.ok).toBe(false);
    expect(across.text).toContain("No thread");
    // A thread allowed to do more than the caller isn't touched.
    await page.invoke("set_setting", { thread: beta.id, setting: "mode", choice: "auto" });
    await waitRow(page, beta.row, "beta's mode to change", (b) => b.meta.settings.some((x) => x.id === "mode" && x.current === "auto"));
    const above = await tool(app, alpha.id, sendCall(beta.row, "hi"));
    expect(above.ok).toBe(false);
    expect(above.text).toContain("more than");
  });

  // Old: a_wait_ends_when_its_thread_goes_away_or_times_out
  test("a wait on a busy thread times out", async () => {
    const { app, page, alpha, beta } = await scene();
    await tool(app, alpha.id, sendCall(beta.row, "make a change"));
    await waitRow(page, beta.row, "beta to be busy", busy);
    const waited = await tool(app, alpha.id, { call: "wait", thread: beta.row, timeout_ms: 1 });
    expect(waited.ok, waited.text).toBe(true);
    expect(waited.value.timedOut).toBe(true);
  });

  // Old: a_wait_ends_when_its_thread_goes_away_or_times_out (the going-away half).
  // A thread goes with its project: Remove project, here without its confirmation.
  test("a wait ends when its thread goes away", async () => {
    const { app, page, project, alpha, beta } = await scene();
    await tool(app, alpha.id, sendCall(beta.row, "make a change"));
    await waitRow(page, beta.row, "beta to be busy", busy);
    const waiting = tool(app, alpha.id, { call: "wait", thread: beta.row, timeout_ms: 45_000 });
    await sleep(400);
    await page.invoke("remove_project", { project: await projectId(page, project) });
    const waited = await waiting;
    expect(waited.ok, waited.text).toBe(false);
    expect(waited.text).toContain("no longer exists");
  });

  // Old: interrupt_stops_the_turn
  test("interrupting a thread stops its turn and holds back what was queued", async () => {
    const { app, page, alpha, beta } = await scene();
    const idle = await tool(app, alpha.id, { call: "interrupt", thread: beta.row, stop: false });
    expect(idle.ok, idle.text).toBe(true);
    expect(idle.value.status).toBe("no_active_run");
    await tool(app, alpha.id, sendCall(beta.row, "make a change"));
    await waitRow(page, beta.row, "beta to be busy", busy);
    await tool(app, alpha.id, sendCall(beta.row, "later", "queue"));
    expect((await byRow(page, beta.row)).meta.queued).toHaveLength(1);
    const stopped = await tool(app, alpha.id, { call: "interrupt", thread: beta.row, stop: true });
    expect(stopped.ok, stopped.text).toBe(true);
    expect(stopped.value.status).toBe("interrupt_requested");
    expect((await byRow(page, beta.row)).meta.queued, "stop holds back what was queued").toHaveLength(0);
    await waitRow(page, beta.row, "beta's turn to stop", (b) => !busy(b));
  });
});

describe("starting threads", () => {
  // Old: launches_a_thread_in_the_sidebar
  test("a launched thread shows in the sidebar, sent its first message by the caller", async () => {
    const { app, page, project, alpha } = await scene();
    const out = await tool(app, alpha.id, launch({ title: "Docs", message: "explain the docs again" }));
    expect(out.ok, out.text).toBe(true);
    const row = out.value.threadId as number;
    expect(row).not.toBe(alpha.row);
    const made = await byRow(page, row);
    expect(made.meta.title).toBe("Docs");
    expect(made.meta.hidden, "a launched thread shows in the sidebar").toBe(false);
    expect(made.meta.agent_name).toBe("Mock");
    expect(sent(made)[0]).toEqual({ text: "explain the docs again", from: { Thread: { id: alpha.row, title: "plan it" } } });
    expect((await threadsOf(page, project)).some((t) => t.row === row), "in the caller's project").toBe(true);
    await page.see(".thread-row .thread-title", "Docs");
  });

  // Old: launching_needs_a_first_message
  test("launching needs a first message, and leaves no blank thread behind", async () => {
    const { app, page, project, alpha } = await scene();
    const before = (await threadsOf(page, project)).length;
    const out = await tool(app, alpha.id, launch({ title: "Docs" }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain("message");
    expect((await threadsOf(page, project)).length).toBe(before);
  });

  // Old: creates_several_threads_at_once
  test("several threads are created at once", async () => {
    const { app, page, alpha } = await scene();
    const titled = (t: string) => newThread({ title: t, message: `explain ${t}` });
    const out = await tool(app, alpha.id, { call: "create", threads: [titled("One"), titled("Two"), titled("Three")] });
    expect(out.ok, out.text).toBe(true);
    const rows = out.value.threads.map((t: any) => t.threadId as number);
    expect(rows).toHaveLength(3);
    const titles = [];
    for (const row of rows) titles.push((await byRow(page, row)).meta.title);
    expect(titles).toEqual(["One", "Two", "Three"]);
    for (const title of titles) await page.see(".thread-row .thread-title", title);
  });

  // Old: launch_with_brief_context_carries_the_callers_digest
  test("a launch with brief context carries the caller's digest to the agent, not to the person", async () => {
    const { app, page, alpha } = await scene();
    const out = await tool(app, alpha.id, launch({ title: "Docs", message: "write docs", context: "brief" }));
    expect(out.ok, out.text).toBe(true);
    const row = out.value.threadId as number;
    // The stand-in agent says back what it was sent.
    const made = await waitRow(page, row, "the new thread's reply", (t) => texts(t).some((x) => x.includes("You said:") && x.includes("read the code first")));
    const reply = texts(made).find((x) => x.includes("You said:"))!;
    const at = (needle: string) => {
      const i = reply.indexOf(needle);
      expect(i, `${JSON.stringify(needle)} in ${JSON.stringify(reply)}`).toBeGreaterThanOrEqual(0);
      return i;
    };
    // (It says back only the start of what it got: the digest, which comes before the message.)
    expect(at('[Chat: the agent in thread "plan it"')).toBeLessThan(at("The thread that started this one"));
    expect(at("The thread that started this one")).toBeLessThan(at("**User:** plan it"));
    expect(sent(made)[0].text, "the person sees the message, not the digest").toBe("write docs");
  });

  // Old: an_agent_adds_a_project
  test("an agent adds a project to the rail without leaving the one that shows", async () => {
    const { app, page, base, config, alpha } = await scene();
    const api = path.join(base, "api");
    const shared = path.join(base, "shared");
    fs.mkdirSync(api);
    fs.mkdirSync(shared);
    const count = (await projectsOf(page)).length;
    const add = (name: string | null) => ({ call: "add_project", folders: [api, shared], name });
    const out = await tool(app, alpha.id, add("Backend"));
    expect(out.ok, out.text).toBe(true);
    expect([out.value.project, out.value.added]).toEqual(["Backend", true]);
    const now = await projectsOf(page);
    expect(now).toHaveLength(count + 1);
    const last = now[now.length - 1];
    expect([last.name, last.path, last.folders]).toEqual(["Backend", api, [shared]]);
    await page.wait("the rail to show it", (_, n) => document.querySelectorAll(".rail-project").length === n, [count + 1]);
    expect(await page.text(".title-project"), "still in the project that showed").toBe("demo");
    await until("the project to be saved", () => settings(config).projects.some((p: any) => (p.path ?? p) === api));
    const again = await tool(app, alpha.id, add(null));
    expect(again.ok, again.text).toBe(true);
    expect(again.value.added).toBe(false);
    expect(await projectsOf(page)).toHaveLength(count + 1);
    const missing = await tool(app, alpha.id, { call: "add_project", folders: [path.join(api, "nowhere")], name: null });
    expect(missing.ok).toBe(false);
    expect(missing.text).toContain("not a folder");
  });

  /** The app with stand-ins for Claude Code and Codex, and a Claude thread mid-turn in `mode`. */
  async function between(mode: string) {
    const bin = tempDir("bin");
    s = await start({ name: "tools", settings: { agents: standIns(bin) } });
    const stop = s.stop;
    s.stop = async () => {
      await stop();
      cleanup(bin);
    };
    const alpha = await callerIn(s.page, s.project, mode);
    return { ...s, alpha };
  }

  // Old: a_launched_thread_on_another_agent_starts_on_its_picks (not its saved picks: the project's picks aren't the interface's to set)
  test("a thread launched on another agent lands on that agent's mode for the caller's, and never a broader one", async () => {
    const { app, page, alpha } = await between("acceptEdits");
    const onCodex = (mode: string | null) => launch({ title: "Review", message: "explain the parser", agent: "codex", mode });
    const denied = await tool(app, alpha.id, onCodex("agent-full-access"));
    expect(denied.ok).toBe(false);
    expect(denied.text).toContain("mode_escalation_denied");
    const out = await tool(app, alpha.id, onCodex(null));
    expect(out.ok, out.text).toBe(true);
    expect(out.value.mode, "acceptEdits lands on Codex's workspace-write").toBe("workspace-write");
    expect((await byRow(page, out.value.threadId)).meta.agent_name).toBe("Codex");
  });

  // Old: picks_for_created_threads_are_not_saved_to_codex
  test("a created thread's mode is put on its session, and isn't saved as anyone's default", async () => {
    const { app, page, config, alpha } = await between("bypassPermissions");
    // The caller's own pick has been noted by now.
    await sleep(1500);
    const picks = () => JSON.stringify([settings(config).project_picks ?? null, settings(config).base_picks ?? null]);
    const before = picks();
    const out = await tool(app, alpha.id, launch({ title: "Fix", message: "explain the parser", agent: "Codex", mode: "agent" }));
    expect(out.ok, out.text).toBe(true);
    const made = await waitRow(page, out.value.threadId, "the asked-for mode on the session", (t) => t.meta.settings.some((x) => x.id === "mode" && x.current === "agent"));
    expect(made.meta.agent_name).toBe("Codex");
    await waitRow(page, out.value.threadId, "its turn to end", (t) => !busy(t));
    await sleep(1500);
    expect(picks(), "a created thread's picks aren't saved as anyone's defaults").toBe(before);
  });

  // Old: a_thread_without_a_session_is_ranked_by_the_mode_it_reopens_in (not the thread no agent ever opened:
  // every thread here has been shown once). After a restart no thread has a session, only the picks it was left with.
  test("a thread without a session is ranked by the mode it reopens in", async () => {
    const bin = tempDir("bin");
    s = await start({ name: "tools", settings: { agents: standIns(bin) } });
    const stop = s.stop;
    s.stop = async () => {
      await stop();
      cleanup(bin);
    };
    const { app, page, project } = s;
    const left = async (title: string, mode: string) => {
      await page.click('.threads-search button[aria-label="New thread"]');
      const blank = await until("the blank thread", async () => (await threadsOf(page, project)).find((t) => t.blank && !t.hidden));
      await setMode(page, blank.id, mode);
      await send(page, title);
      const found = await threadTitled(page, project, title);
      await waitRow(page, found.row, `${title} to finish`, (t) => t.meta.state === "Done");
      return found.row;
    };
    const deploy = await left("explain the deploy", "bypassPermissions");
    const careful = await left("explain with care", "default");
    await app.relaunch();
    await page.see(".composer-input .cm-content");
    const alpha = await callerIn(page, project, "default");
    const above = await tool(app, alpha.id, sendCall(deploy, "ship it"));
    expect(above.ok, "reopens in bypassPermissions").toBe(false);
    expect(above.text).toContain("allows more than your mode");
    const fine = await tool(app, alpha.id, sendCall(careful, "ship it"));
    expect(fine.ok, fine.text).toBe(true);
  });

  // Old: a_child_whose_agent_lacks_its_mode_never_runs
  test("a child whose agent lacks its mode never runs", async () => {
    const { app, page, alpha } = await between("acceptEdits");
    const out = await tool(app, alpha.id, delegate("review parser", { agent: "Codex" }));
    expect(out.ok, out.text).toBe(true);
    const task = await waitTask(page, alpha.row, out.value.taskId, "the task to end", ended);
    expect(task.status).toBe("failed");
    expect(task.result ?? "").toContain("doesn't offer mode workspace-write");
    expect(texts(await byRow(page, out.value.childThreadId)), "the agent never answered").toEqual([]);
  });
});

describe("hand-offs", () => {
  // Old: delegating_starts_a_hidden_child
  test("delegating starts a hidden child, told its role and who asked", async () => {
    const { app, page, alpha } = await scene();
    const out = await tool(app, alpha.id, delegate("review parser", { role: "review" }));
    expect(out.ok, out.text).toBe(true);
    expect(out.value.status).toBe("running");
    expect(typeof out.value.next).toBe("string");
    const child = out.value.childThreadId as number;
    const task = (await byRow(page, alpha.row)).meta.tasks.find((t) => t.id === out.value.taskId)!;
    expect(task.child).toBe(child);
    const made = await byRow(page, child);
    expect([made.meta.hidden, made.meta.parent, made.meta.root, made.meta.title]).toEqual([true, alpha.row, alpha.row, "review parser"]);
    expect(await page.texts(".thread-row .thread-title"), "a child stays out of the sidebar").not.toContain("review parser");
    const said = await waitRow(page, child, "the child's reply", (t) => texts(t).some((x) => x.includes("You said:") && x.includes("read the code first")));
    const reply = texts(said).find((x) => x.includes("You said:"))!;
    const order = ['[Chat: the agent in thread "plan it"', "Act as the review sub-agent for this task.", "review parser"].map((n) => reply.indexOf(n));
    expect(order.every((i) => i >= 0), reply).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  // Old: a_long_task_title_is_cut_to_72_characters
  test("a long task's title is cut to 72 characters", async () => {
    const { app, page, alpha } = await scene();
    const out = await tool(app, alpha.id, delegate("explain ".repeat(20)));
    expect(out.ok, out.text).toBe(true);
    expect([...(await byRow(page, out.value.childThreadId)).meta.title]).toHaveLength(72);
  });

  // Old: task_status_reads_and_marks_the_result_delivered
  test("task_status reads the result and marks it delivered", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const out = await tool(app, alpha.id, delegate("explain the parser"));
    expect(out.ok, out.text).toBe(true);
    const owed = await waitTask(page, alpha.row, out.value.taskId, "the child to finish", ended);
    expect(owed.delivery, "held for a parent that can't be steered").toBe("owed");
    const last = texts(await byRow(page, out.value.childThreadId)).at(-1)!;
    const status = await tool(app, alpha.id, { call: "task_status", task: out.value.taskId });
    expect(status.ok, status.text).toBe(true);
    expect(status.value.status).toBe("completed");
    expect(status.value.summary).toBe(last.trim());
    expect(status.value.next, "nothing to follow once it's done").toBeUndefined();
    const now = (await byRow(page, alpha.row)).meta.tasks.find((t) => t.id === out.value.taskId)!;
    expect([now.status, now.delivery]).toEqual(["completed", "delivered"]);
  });

  // Old: cancel_stops_the_child_and_drops_the_wake
  test("cancelling stops the child and drops the wake, unless the child now allows more", async () => {
    const { app, page, alpha } = await scene();
    const out = await tool(app, alpha.id, delegate("review parser"));
    const child = out.value.childThreadId as number;
    await waitRow(page, child, "the child to be at work", busy);
    const childId = await idOf(page, child);
    const cancelled = await tool(app, alpha.id, { call: "task_cancel", task: out.value.taskId, reason: null });
    expect(cancelled.ok, cancelled.text).toBe(true);
    expect(cancelled.value.status).toBe("cancelled");
    const task = (await byRow(page, alpha.row)).meta.tasks.find((t) => t.id === out.value.taskId)!;
    expect([task.status, task.delivery]).toEqual(["cancelled", "dropped"]);
    await waitRow(page, child, "the child to stop", (t) => !busy(t));
    void childId;

    // A child the person has since given a broader mode is out of reach.
    const second = await tool(app, alpha.id, delegate("review parser"));
    const other = second.value.childThreadId as number;
    await waitRow(page, other, "the second child to wait", (t) => t.meta.state === "Waiting");
    await page.invoke("set_setting", { thread: await idOf(page, other), setting: "mode", choice: "auto" });
    await waitRow(page, other, "its mode to change", (t) => t.meta.settings.some((x) => x.id === "mode" && x.current === "auto"));
    const refused = await tool(app, alpha.id, { call: "task_cancel", task: second.value.taskId, reason: null });
    expect(refused.ok).toBe(false);
    expect(refused.text).toContain("allows more than your mode");
    expect((await byRow(page, alpha.row)).meta.tasks.find((t) => t.id === second.value.taskId)!.status).toBe("running");
  });

  // Old: wait_mode_returns_the_result_or_falls_back_to_waking
  test("a waited hand-off returns the result, or the child's request, or falls back to waking", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const done = await tool(app, alpha.id, delegate("explain the parser", { wait: true }));
    expect(done.ok, done.text).toBe(true);
    expect([done.value.status, done.value.waitTimedOut]).toEqual(["completed", false]);
    expect(done.value.summary).toBeTruthy();
    const tasks = async () => (await byRow(page, alpha.row)).meta.tasks;
    expect((await tasks()).find((t) => t.id === done.value.taskId)!.delivery, "the wait handed the result over").toBe("delivered");

    // A child that stops to ask the person ends the wait too.
    const asking = await tool(app, alpha.id, delegate("review parser", { wait: true }));
    expect(asking.ok, asking.text).toBe(true);
    expect(asking.value.status).toBe("waiting");
    expect(typeof asking.value.pendingApproval).toBe("string");

    const late = await tool(app, alpha.id, delegate("explain the parser", { wait: true, timeout_ms: 1 }));
    expect(late.ok, late.text).toBe(true);
    expect(late.value.waitTimedOut).toBe(true);
    expect(typeof late.value.next).toBe("string");
    expect((await tasks()).find((t) => t.id === late.value.taskId)!.delivery, "a timed-out wait leaves the wake owed").toBe("owed");
  });
});

describe("waking the parent", () => {
  // Old: a_busy_parent_gets_the_result_after_its_turn, children_finishing_together_arrive_as_one_message
  test("a busy parent that can't be steered gets its children's results after its turn, as one message", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const one = await tool(app, alpha.id, delegate("explain the parser", { title: "Docs" }));
    const two = await tool(app, alpha.id, delegate("explain the lexer", { title: "Tests" }));
    for (const out of [one, two]) await waitTask(page, alpha.row, out.value.taskId, "the child to finish", ended);
    const held = await byRow(page, alpha.row);
    expect(fromChat(held), "nothing lands mid-turn on an agent that can't be steered").toEqual([]);
    expect(held.meta.tasks.map((t) => t.delivery)).toEqual(["owed", "owed"]);
    await allow(page);
    const woken = await waitRow(page, alpha.row, "the results to arrive", (t) => fromChat(t).length > 0);
    const message = fromChat(woken);
    expect(message).toHaveLength(1);
    const head = (out: typeof one, title: string) => `Delegated task ${out.value.taskId} (${title}) in child thread ${out.value.childThreadId} [completed]:\n`;
    expect(message[0].startsWith(head(one, "Docs")), message[0]).toBe(true);
    expect(message[0]).toContain(`\n\n${head(two, "Tests")}`);
    expect(woken.meta.tasks.map((t) => t.delivery)).toEqual(["delivered", "delivered"]);
  });

  // Old: a_failed_or_stopped_child_says_so
  test("a failed or stopped child says so", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const failed = await tool(app, alpha.id, delegate("sign in first"));
    const stopped = await tool(app, alpha.id, delegate("review parser"));
    await waitTask(page, alpha.row, failed.value.taskId, "the signed-out child to fail", ended);
    await waitRow(page, stopped.value.childThreadId, "the other child to wait", (t) => t.meta.state === "Waiting");
    await page.invoke("stop_turn", { thread: await idOf(page, stopped.value.childThreadId) });
    await waitTask(page, alpha.row, stopped.value.taskId, "the stopped child's task to end", ended);
    await allow(page);
    const woken = await waitRow(page, alpha.row, "the results to arrive", (t) => fromChat(t).length > 0);
    const message = fromChat(woken).join("\n");
    expect(message).toContain(`in child thread ${failed.value.childThreadId} [failed]:\n`);
    expect(message, "the reason").toContain("isn't signed in");
    expect(message).toContain(`in child thread ${stopped.value.childThreadId} [stopped]`);
  });

  // Old: a_stopped_or_paused_thread_is_not_woken_by_an_owed_result
  test("a thread the person just stopped isn't woken by a result it's owed", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const out = await tool(app, alpha.id, delegate("explain the parser"));
    await waitTask(page, alpha.row, out.value.taskId, "the child to finish", ended);
    await page.invoke("stop_turn", { thread: alpha.id });
    const rested = await waitRow(page, alpha.row, "the parent to stop", (t) => !busy(t));
    expect(fromChat(rested), "the person just stopped it").toEqual([]);
    expect(rested.meta.tasks[0].delivery).toBe("owed");
  });

  // Old: results_over_16kb_point_to_task_status
  test("a result too long to hand back whole points to task_status", async () => {
    const { app, page, alpha } = await scene({ settings: { agents: [PLAIN_AGENT] } });
    const small = await tool(app, alpha.id, delegate("explain the parser", { title: "Small" }));
    const big = await tool(app, alpha.id, delegate("write a huge report", { title: "Big" }));
    for (const out of [small, big]) await waitTask(page, alpha.row, out.value.taskId, "the child to finish", ended);
    await allow(page);
    const woken = await waitRow(page, alpha.row, "the results to arrive", (t) => fromChat(t).length > 0);
    const message = fromChat(woken);
    expect(message).toHaveLength(1);
    expect(message[0]).toContain(`Delegated task ${small.value.taskId} (Small)`);
    expect(message[0]).toContain("How the tab strip works");
    const pointer = `Delegated task ${big.value.taskId} (Big) in child thread ${big.value.childThreadId} [completed]. Use task_status with taskId ${big.value.taskId} to read the result.`;
    expect(message[0].endsWith(pointer), message[0].slice(-300)).toBe(true);
    expect(message[0].length).toBeLessThan(16 * 1024);
    // And there it is, whole.
    const status = await tool(app, alpha.id, { call: "task_status", task: big.value.taskId });
    expect(status.ok, status.text).toBe(true);
    expect(JSON.stringify(status.value)).toContain("x".repeat(2000));
  });

  test.todo("a_queued_wake_is_sent_after_a_restart: a wake is queued only when it lands on a parent already mid-turn on an agent that can be steered but refuses the steer, which neither stand-in does (a result for a busy parent is steered in or held as owed, never queued); queued messages surviving is crates/core/src/store.rs::links_and_queued_messages_survive_a_save_and_load");
});

describe("stopping", () => {
  // Old: interrupting_with_stop_pauses_the_threads_children
  test("another thread's interrupt with stop pauses the thread's hand-offs", async () => {
    const { app, page, project, alpha } = await scene();
    const out = await tool(app, alpha.id, delegate("review parser"));
    await waitRow(page, out.value.childThreadId, "the child to be at work", busy);
    const other = await caller(page, project, "plan something else", true);
    const stopped = await tool(app, other.id, { call: "interrupt", thread: alpha.row, stop: true });
    expect(stopped.ok, stopped.text).toBe(true);
    await waitTask(page, alpha.row, out.value.taskId, "the task to pause", (t) => t.status === "paused");
    await waitRow(page, out.value.childThreadId, "the child to stop", (t) => !busy(t));
  });

  // Old: stop_pauses_grandchildren_below_a_child_that_ended_its_turn
  test("stop reaches a grandchild below a child that ended its turn", async () => {
    const { app, page, alpha } = await scene();
    // The stand-in agent hands "hand off: …" on to a child of its own and ends its turn.
    const out = await tool(app, alpha.id, delegate("hand off: review parser"));
    expect(out.ok, out.text).toBe(true);
    const middle = await waitRow(page, out.value.childThreadId, "the child to hand on and end its turn", (t) => t.meta.tasks.length === 1 && !busy(t));
    const grand = middle.meta.tasks[0];
    await waitRow(page, grand.child, "the grandchild to be at work", busy);
    await page.invoke("stop_turn", { thread: alpha.id });
    await until("the grandchild's task to pause", async () => (await byRow(page, out.value.childThreadId)).meta.tasks[0].status === "paused");
    await waitRow(page, grand.child, "the grandchild to stop", (t) => !busy(t));
  });

  // Old: a_message_from_another_thread_resumes_paused_hand_offs
  test("a message from another thread resumes the hand-offs a stop paused", async () => {
    const { app, page, project, alpha } = await scene();
    const out = await tool(app, alpha.id, delegate("review parser"));
    await waitRow(page, out.value.childThreadId, "the child to be at work", busy);
    await page.invoke("stop_turn", { thread: alpha.id });
    await waitTask(page, alpha.row, out.value.taskId, "the task to pause", (t) => t.status === "paused");
    await waitRow(page, alpha.row, "the parent to stop", (t) => !busy(t));
    const other = await caller(page, project, "plan something else", true);
    const went = await tool(app, other.id, sendCall(alpha.row, "explain where you got to"));
    expect(went.ok, went.text).toBe(true);
    await waitTask(page, alpha.row, out.value.taskId, "the task to go again", (t) => t.status === "running");
  });
});
