// The real app, started for a test and driven through its debug socket
// (src-tauri/src/debug.rs): a debug build of the Tauri binary with the built
// interface inside it, a settings folder of its own, and the stand-in agent.
// Nothing here touches the OS's mouse, keyboard or focus, and on the Mac its
// windows aren't seen: CHAT_E2E_SHOW=1 puts them on screen, to watch a test.
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pageLib, type PageLib } from "./page.ts";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const BINARY = process.env.CHAT_E2E_BINARY ?? path.join(ROOT, "target/e2e/debug/chat");
export const MOCK_AGENT = path.join(ROOT, "scripts/mock-agent.py");

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Poll `check` until it gives something truthy; that's returned. */
export async function until<T>(what: string, check: () => Promise<T> | T, timeout = 15_000, every = 60): Promise<NonNullable<T>> {
  const start = Date.now();
  let last: unknown;
  // CHAT_E2E_TRACE=1 says what each wait is for, to see where a test stalls.
  if (process.env.CHAT_E2E_TRACE) console.log(`[e2e] waiting for ${what}`);
  for (;;) {
    try {
      const value = await check();
      if (value) return value as NonNullable<T>;
      last = value;
    } catch (e) {
      last = e;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`timed out after ${timeout} ms waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`);
    }
    await sleep(every);
  }
}

type InPage<A extends unknown[], R> = (e2e: PageLib, ...args: A) => R;

/** One window's interface: its webview, by label ("ui" is the first window's). */
export class Page {
  readonly app: App;
  readonly label: string;

  constructor(app: App, label: string) {
    this.app = app;
    this.label = label;
  }

  /** The window this interface sits in, as the backend labels it. */
  get window(): string {
    return this.label === "ui" ? "main" : this.label.replace(/^ui-/, "");
  }

  /** Run `fn` in the page, with the page library first; its value comes back (it must be JSON). */
  async eval<A extends unknown[], R>(fn: InPage<A, R>, ...args: A): Promise<Awaited<R>> {
    const script = `(() => { try { if (!window.__e2e) (${pageLib.toString()})(); const v = (${fn.toString()})(window.__e2e, ...${JSON.stringify(args)}); return JSON.stringify({ ok: v === undefined ? null : v }); } catch (e) { return JSON.stringify({ err: String(e) + (e && e.stack ? "\\n" + e.stack : "") }); } })()`;
    const reply = await this.app.raw(this.label, script);
    let outer: unknown;
    try {
      outer = JSON.parse(reply);
    } catch {
      throw new Error(`the debug socket answered ${reply.slice(0, 200)}`);
    }
    if (typeof outer !== "string" || !outer.startsWith("{")) throw new Error(`eval in ${this.label}: ${String(outer)}`);
    const result = JSON.parse(outer) as { ok?: unknown; err?: string };
    if (result.err) throw new Error(`in ${this.label}: ${result.err}`);
    return result.ok as Awaited<R>;
  }

  /** As `eval`, for a function that returns a promise: waits for it to settle. */
  async evalAsync<A extends unknown[], R>(fn: InPage<A, R>, ...args: A): Promise<Awaited<R>> {
    const id = `r${Math.random().toString(36).slice(2)}`;
    const starter = new Function(
      "e2e",
      "id",
      "args",
      `Promise.resolve().then(() => (${fn.toString()})(e2e, ...args)).then((v) => { e2e.results[id] = { ok: v === undefined ? null : v }; }, (e) => { e2e.results[id] = { err: String((e && e.message) || e) }; });`,
    ) as (e2e: PageLib, id: string, args: unknown[]) => void;
    await this.eval(starter, id, args);
    const result = await until(`a promise in ${this.label}`, () =>
      this.eval((e2e, id) => {
        const r = e2e.results[id];
        if (r) delete e2e.results[id];
        return r as { ok?: unknown; err?: string } | undefined;
      }, id),
    );
    if (result.err) throw new Error(`in ${this.label}: ${result.err}`);
    return result.ok as Awaited<R>;
  }

  /** Wait until `fn` gives something truthy in the page. */
  wait<A extends unknown[], R>(what: string, fn: InPage<A, R>, args?: A, timeout?: number): Promise<NonNullable<Awaited<R>>> {
    return until(what, () => this.eval(fn, ...((args ?? []) as A)), timeout) as Promise<NonNullable<Awaited<R>>>;
  }

  /** Wait for an element (holding `text`, when given) to be drawn. */
  async see(selector: string, text?: string, timeout?: number): Promise<void> {
    await this.wait(`${selector}${text == null ? "" : ` with ${JSON.stringify(text)}`} to show`, (e2e, s, t) => e2e.visible(s, t ?? undefined), [selector, text ?? null], timeout);
  }

  /** Wait for an element to go (or stop being drawn). */
  async gone(selector: string, text?: string, timeout?: number): Promise<void> {
    await this.wait(`${selector}${text == null ? "" : ` with ${JSON.stringify(text)}`} to go`, (e2e, s, t) => !e2e.visible(s, t ?? undefined), [selector, text ?? null], timeout);
  }

  /** Wait for text anywhere in the page (or under `selector`). */
  async seeText(text: string, selector = "body", timeout?: number): Promise<void> {
    await this.wait(`the text ${JSON.stringify(text)}`, (e2e, s, t) => [...document.querySelectorAll<HTMLElement>(s)].some((el) => (el.innerText ?? el.textContent ?? "").includes(t)), [selector, text], timeout);
  }

  async has(selector: string, text?: string): Promise<boolean> {
    return this.eval((e2e, s, t) => e2e.visible(s, t ?? undefined), selector, text ?? null);
  }

  async count(selector: string): Promise<number> {
    return this.eval((_, s) => document.querySelectorAll(s).length, selector);
  }

  async text(selector = "body"): Promise<string> {
    return this.eval((e2e, s) => {
      const el = e2e.need(s);
      return el.innerText ?? el.textContent ?? "";
    }, selector);
  }

  async texts(selector: string): Promise<string[]> {
    return this.eval((e2e, s) => e2e.texts(s), selector);
  }

  /** Click once it's drawn. */
  async click(selector: string, text?: string, init?: MouseEventInit): Promise<void> {
    await this.see(selector, text);
    await this.eval((e2e, s, t, i) => e2e.click(s, t ?? undefined, i ?? undefined), selector, text ?? null, init ?? null);
  }

  async dblclick(selector: string, text?: string): Promise<void> {
    await this.see(selector, text);
    await this.eval((e2e, s, t) => e2e.dblclick(s, t ?? undefined), selector, text ?? null);
  }

  async rightClick(selector: string, text?: string): Promise<void> {
    await this.see(selector, text);
    await this.eval((e2e, s, t) => e2e.rightClick(s, t ?? undefined), selector, text ?? null);
  }

  async hover(selector: string, text?: string): Promise<void> {
    await this.see(selector, text);
    await this.eval((e2e, s, t) => e2e.hover(s, t ?? undefined), selector, text ?? null);
  }

  /** Fill an input or textarea. */
  async fill(selector: string, value: string): Promise<void> {
    await this.see(selector);
    await this.eval((e2e, s, v) => e2e.fill(s, v), selector, value);
  }

  /** Type into a CodeMirror view (composer, editor, commit box). */
  async type(selector: string, text: string): Promise<void> {
    await this.see(selector);
    await this.eval((e2e, s, t) => e2e.cmType(s, t), selector, text);
  }

  /** A key press to what has focus, or to `target`. */
  async key(combo: string, target?: string): Promise<void> {
    await this.eval((e2e, c, t) => void e2e.key(c, t ?? undefined), combo, target ?? null);
  }

  /** Pick a menu bar item for this window, as a click on it would. */
  async menu(item: string): Promise<void> {
    await this.app.raw(`!menu ${item} ${this.window}`, "");
  }

  /** Call a backend command from this window. */
  async invoke<T = unknown>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    return this.evalAsync((e2e, c, a) => e2e.invoke(c, a), command, args) as Promise<T>;
  }

  /** Wait for the interface to have loaded and drawn its first frame. */
  async ready(timeout = 30_000): Promise<void> {
    await until(`${this.label} to load`, () => this.eval(() => document.readyState === "complete" && !!document.querySelector("#root")?.firstElementChild), timeout, 100);
  }
}

export interface LaunchOptions {
  /** The settings folder; made (empty) when it isn't there. */
  config: string;
  env?: Record<string, string>;
}

export class App {
  proc: ChildProcess | null = null;
  output = "";
  private exited: Promise<void> = Promise.resolve();
  readonly socket: string;
  readonly options: LaunchOptions;
  readonly main: Page;

  private constructor(options: LaunchOptions) {
    this.options = options;
    this.main = new Page(this, "ui");
    // Short: a Unix socket's path has little room.
    this.socket = path.join(os.tmpdir(), `chat-e2e-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sock`);
  }

  /** Start the app and wait for its first window's interface. */
  static async launch(options: LaunchOptions): Promise<App> {
    const app = new App(options);
    await app.start();
    return app;
  }

  private async start() {
    if (!fs.existsSync(BINARY)) throw new Error(`no app at ${BINARY}: run \`pnpm test:e2e\` (it builds one), or \`node e2e/build.mjs\``);
    fs.mkdirSync(this.options.config, { recursive: true });
    this.output = "";
    const proc = spawn(BINARY, [], {
      cwd: os.tmpdir(),
      // A Trash of the test's own (honoured by debug builds), beside its settings: the real one is left alone.
      env: { ...process.env, CHAT_CONFIG_DIR: this.options.config, CHAT_DEBUG_SOCKET: this.socket, CHAT_NO_FOCUS: "1", ...(process.env.CHAT_E2E_SHOW ? {} : { CHAT_HEADLESS: "1" }), CHAT_TEST_TRASH_DIR: path.join(path.dirname(this.options.config), "trash"), ...this.options.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.proc = proc;
    proc.stdout!.on("data", (d) => (this.output += d));
    proc.stderr!.on("data", (d) => (this.output += d));
    this.exited = new Promise((done) => proc.once("exit", () => done()));
    live.add(this);
    // Noted for the run's teardown, which stops whatever a worker left behind.
    if (process.env.CHAT_E2E_PIDS && proc.pid) fs.appendFileSync(process.env.CHAT_E2E_PIDS, `${proc.pid}\n`);
    try {
      await until("the debug socket", () => fs.existsSync(this.socket) || this.died(), 30_000, 50);
      await this.main.ready();
    } catch (e) {
      // An app that never came up isn't left on screen.
      proc.kill("SIGKILL");
      live.delete(this);
      this.proc = null;
      throw e;
    }
  }

  private died(): never | false {
    if (this.proc && this.proc.exitCode != null) throw new Error(`the app exited (${this.proc.exitCode}):\n${this.output.slice(-2000)}`);
    return false;
  }

  /** One exchange with the debug socket: a first line, then a script. */
  raw(first: string, script: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const stream = net.connect(this.socket);
      const chunks: Buffer[] = [];
      stream.on("data", (c) => chunks.push(c));
      // An eval answers within the socket's own 10 s; past that nothing is coming.
      const timer = setTimeout(() => {
        stream.destroy();
        reject(new Error(`the debug socket didn't answer ${first}`));
      }, 20_000);
      stream.on("end", () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      stream.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      // Written, and only then ended, a tick later: ended along with the
      // write, the far side now and then never hears the end (one request in
      // a hundred or so), and it reads until it does.
      stream.on("connect", () => stream.write(`${first}\n${script}`, () => setTimeout(() => stream.end(), 0)));
    });
  }

  /** The windows open, and every webview (interfaces are `ui`, `ui-<window>`). */
  async windows(): Promise<{ windows: string[]; webviews: string[] }> {
    return JSON.parse(await this.raw("!windows", ""));
  }

  page(label: string): Page {
    return new Page(this, label);
  }

  /** Wait for a window beyond `known` to open; gives its interface, loaded. */
  async newWindow(known: string[], timeout = 15_000): Promise<Page> {
    const label = await until("a new window", async () => (await this.windows()).windows.find((w) => !known.includes(w)), timeout);
    const page = this.page(`ui-${label}`);
    await until(`${label}'s interface`, async () => (await this.windows()).webviews.includes(page.label), timeout);
    await page.ready();
    return page;
  }

  /** Leave as ⌘ Q does, so what's saved on the way out is saved. */
  async quit(): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    live.delete(this);
    if (proc.exitCode == null) {
      // Whatever happens to the ask (the socket may be waiting on a stuck eval), it goes within 8 s.
      const timer = setTimeout(() => proc.kill("SIGKILL"), 8000);
      void this.raw("!quit", "").catch(() => {});
      await this.exited;
      clearTimeout(timer);
    }
    fs.rmSync(this.socket, { force: true });
  }

  /** Quit and start again on the same settings folder: what a restart brings back.
   *  `between` runs while the app is down (a file going while it's closed, say). */
  async relaunch(between?: () => void | Promise<void>): Promise<void> {
    await this.quit();
    await between?.();
    await this.start();
  }
}

// Apps a failed test left running go with the test process.
const live = new Set<App>();
const killLive = () => {
  for (const app of live) app.proc?.kill("SIGKILL");
};
process.on("exit", killLive);
// A worker told to go (a hung test, ⌃ C) takes its apps with it; `exit` alone isn't heard then.
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
  process.on(signal, () => {
    killLive();
    process.exit(1);
  });
}
