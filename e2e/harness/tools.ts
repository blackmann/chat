// Chat's own tools, called the way an agent's tool server calls them: one
// JSON line to the app's local socket (crates/core/src/worktree_tool.rs),
// one line back. And what the hand-off tests read: a thread's blocks and
// the tasks it started.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { MOCK_AGENT, ROOT, type App, type Page, until } from "./app.ts";
import { COMPOSER, send, threadsOf, type ThreadSummary } from "./index.ts";

/** The stand-in agent without steering: messages wait for its turn to end. */
export const PLAIN_AGENT = { name: "Mock", command: "python3", args: [path.join(ROOT, "e2e/agents/plain-agent.py")] };
export const MOCK = { name: "Mock", command: "python3", args: [MOCK_AGENT] };

/** One line to the socket agents' tools talk to; the line that comes back. */
export function toolLine(app: App, message: unknown, timeout = 70_000): Promise<string> {
  const socket = path.join(os.tmpdir(), `chat-${app.proc!.pid}.sock`);
  return new Promise((resolve, reject) => {
    const stream = net.connect(socket);
    let got = "";
    const timer = setTimeout(() => {
      stream.destroy();
      reject(new Error("the tool socket didn't answer"));
    }, timeout);
    stream.on("data", (d) => {
      got += d;
      if (got.includes("\n")) {
        clearTimeout(timer);
        stream.destroy();
        resolve(got.trim());
      }
    });
    stream.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    stream.write(JSON.stringify(message) + "\n");
  });
}

export interface ToolReply {
  ok: boolean;
  /** The answer, read as JSON when it is. */
  value: any;
  text: string;
}

/** A thread tool call from the agent of the thread with in-memory id `thread`. */
export async function tool(app: App, thread: number, call: Record<string, unknown>, timeout?: number): Promise<ToolReply> {
  const reply = JSON.parse(await toolLine(app, { Threads: { thread, call } }, timeout)) as { text: string; error: boolean };
  let value: any = reply.text;
  try {
    value = JSON.parse(reply.text);
  } catch {
    // Plain words: an error, mostly.
  }
  return { ok: !reply.error, value, text: reply.text };
}

export const list = (more: Record<string, unknown> = {}) => ({ call: "list", title_contains: null, statuses: [], include_children: false, limit: 10, cursor: null, ...more });
export const readCall = (thread: number, more: Record<string, unknown> = {}) => ({ call: "read", thread, view: "messages", before: null, after: null, limit: 10, max_chars_per_item: 500, item: null, text_offset: null, ...more });
export const sendCall = (thread: number, message: string, mode: "auto" | "queue" | "steer" = "auto") => ({ call: "send", thread, message, mode });
export const launch = (more: Record<string, unknown> = {}) => ({ call: "launch", ...newThread(more) });
export const newThread = (more: Record<string, unknown> = {}) => ({ title: null, message: null, agent: null, model: null, mode: null, context: "none", ...more });
export const delegate = (task: string, more: Record<string, unknown> = {}) => ({ call: "delegate", task, title: null, role: "general", agent: null, model: null, mode: null, context: "none", wait: false, timeout_ms: 45_000, ...more });

export interface Task {
  id: number;
  parent: number;
  child: number;
  prompt: string;
  role: string;
  status: "running" | "waiting" | "completed" | "failed" | "cancelled" | "stopped" | "paused";
  result: string | null;
  delivery: "owed" | "delivered" | "dropped";
}

export interface Snapshot {
  meta: { id: number; row: number | null; title: string; state: ThreadSummary["state"]; hidden: boolean; parent: number | null; root: number | null; tasks: Task[]; task: Task | null; queued: unknown[]; settings: { id: string; current: string }[]; agent_name: string; unloaded: boolean };
  blocks: any[];
}

/** A thread as the interface is given it: its blocks and what's known of it. */
export const snapshot = (page: Page, thread: number) => page.invoke<Snapshot>("watch_thread", { thread });

/** The in-memory id of the thread saved as `row`. */
export async function idOf(page: Page, row: number): Promise<number> {
  const place = await page.invoke<{ thread: number } | null>("thread_place", { row });
  if (!place) throw new Error(`no thread saved as ${row}`);
  return place.thread;
}

export const byRow = async (page: Page, row: number) => snapshot(page, await idOf(page, row));

/** The messages a thread was sent, with who sent each: "Person", "Chat", or the sending thread. */
export function sent(snap: Snapshot): { text: string; from: any }[] {
  return snap.blocks.flatMap((b) => (b.User ? [{ text: b.User.text as string, from: b.User.from }] : []));
}
export const fromChat = (snap: Snapshot) => sent(snap).filter((m) => m.from === "Chat").map((m) => m.text);
export const texts = (snap: Snapshot): string[] => snap.blocks.flatMap((b) => (typeof b.Text === "string" ? [b.Text] : []));

/** Wait for the thread saved as `row` to satisfy `done`; gives its snapshot then. */
export function waitRow(page: Page, row: number, what: string, done: (s: Snapshot) => unknown, timeout = 30_000): Promise<Snapshot> {
  return until(what, async () => {
    const snap = await byRow(page, row);
    return done(snap) ? snap : null;
  }, timeout, 100);
}

/** Wait for a task of the thread saved as `parent` to satisfy `done`. */
export function waitTask(page: Page, parent: number, task: number, what: string, done: (t: Task) => unknown, timeout = 30_000): Promise<Task> {
  return until(what, async () => {
    const found = (await byRow(page, parent)).meta.tasks.find((t) => t.id === task);
    return found && done(found) ? found : null;
  }, timeout, 100);
}

export const ended = (t: Task) => !["running", "waiting", "paused"].includes(t.status);
export const busy = (s: Snapshot) => s.meta.state === "Running" || s.meta.state === "Waiting";

export interface Caller {
  /** In-memory id: what the tool socket takes for the caller. */
  id: number;
  /** Saved id: what agents see. */
  row: number;
  title: string;
}

/** The project's thread titled `title`, once it has been saved. */
export async function threadTitled(page: Page, project: string, title: string): Promise<Caller> {
  const t = await until(`the thread ${title}`, async () => (await threadsOf(page, project)).find((t) => t.title === title && t.row != null));
  return { id: t.id, row: t.row!, title };
}

/** Start a fresh thread in the project that shows (the threads list's button). */
export async function freshThread(page: Page) {
  await page.click('.threads-search button[aria-label="New thread"]');
  await page.wait("an empty thread", () => !document.querySelector('.pane[data-kind="chat"]:not([hidden]) .chat-row[data-block]'));
}

/** A thread mid-turn, as it is when its agent calls a tool: the stand-in
 *  agent waits on its edit's permission until answered. */
export async function caller(page: Page, project: string, title = "plan it", fresh = false): Promise<Caller> {
  if (fresh) await freshThread(page);
  await send(page, title);
  const found = await threadTitled(page, project, title);
  await until(`${title} to wait on its permission`, async () => (await snapshot(page, found.id)).meta.state === "Waiting", 30_000, 100);
  return found;
}

/** A thread whose one turn has finished: the stand-in agent explains without asking. */
export async function finished(page: Page, project: string, title = "explain the docs", fresh = false): Promise<Caller> {
  if (fresh) await freshThread(page);
  await send(page, title);
  const found = await threadTitled(page, project, title);
  await until(`${title} to finish`, async () => (await snapshot(page, found.id)).meta.state === "Done", 30_000, 100);
  return found;
}

/** Stand-ins for the agents Chat ships, told apart (as Chat tells them) by their
 *  adapters' file names: the mock behind each, Claude's offering Claude's modes
 *  and Codex's the mock's own (which has Codex's `agent`, and no `workspace-write`).
 *  Made in `dir`, a folder of the test's. */
export function standIns(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const make = (file: string, env: string) => {
    const at = path.join(dir, file);
    fs.writeFileSync(at, `#!/bin/sh\n${env}exec python3 ${JSON.stringify(MOCK_AGENT)} "$@"\n`, { mode: 0o755 });
    return at;
  };
  return [
    { name: "Claude Code", command: make("claude-agent-acp", "export MOCK_MODES=claude\n"), args: [] },
    { name: "Codex", command: make("codex-acp", ""), args: [] },
  ];
}

/** Put the thread with in-memory id `thread` in `mode`, once its agent has said which modes it has. */
export async function setMode(page: Page, thread: number, mode: string) {
  await until("the thread's modes", async () => (await snapshot(page, thread)).meta.settings.some((x) => x.id === "mode"), 30_000, 100);
  await page.invoke("set_setting", { thread, setting: "mode", choice: mode });
  await until(`the mode to be ${mode}`, async () => (await snapshot(page, thread)).meta.settings.some((x) => x.id === "mode" && x.current === mode), 30_000, 100);
}

/** A fresh thread put in `mode` and then mid-turn for as long as the test runs
 *  (the stand-in agent holds the turn), whatever the mode asks before. */
export async function callerIn(page: Page, project: string, mode: string, title = "plan it and hold the turn"): Promise<Caller> {
  await freshThread(page);
  const blank = await until("the blank thread", async () => (await threadsOf(page, project)).find((t) => t.blank && !t.hidden));
  await setMode(page, blank.id, mode);
  await send(page, title);
  const found = await threadTitled(page, project, title);
  await until(`${title} to be mid-turn`, async () => (await snapshot(page, found.id)).meta.state === "Running", 30_000, 100);
  return found;
}

export { COMPOSER };
