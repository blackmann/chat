// What the tests import: the app, fixtures, and the few moves nearly every
// test makes (start on a demo project, send a message, answer a permission,
// wait for the turn to end).
import path from "node:path";
import { App, Page, until } from "./app.ts";
import { cleanup, configFor, demo, tempDir } from "./fixture.ts";

export * from "./app.ts";
export * from "./fixture.ts";

export interface Started {
  app: App;
  /** The first window's interface. */
  page: Page;
  /** The test's own folder: the project, the settings, anything else it makes. */
  base: string;
  /** The demo project (the first of `projects`). */
  project: string;
  projects: string[];
  config: string;
  /** Quit the app and remove the folder. */
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Names the temporary folder. */
  name?: string;
  /** Merged into settings.json. */
  settings?: Record<string, unknown>;
  /** The projects to open with; by default the demo project alone. */
  projects?: (base: string) => string[];
  /** Done to the folders before the app starts. */
  before?: (base: string, projects: string[]) => void;
  env?: Record<string, string>;
}

/** The app on a fresh demo project, its first thread showing. */
export async function start(options: StartOptions = {}): Promise<Started> {
  const base = tempDir(options.name);
  const projects = options.projects ? options.projects(base) : [demo(base)];
  options.before?.(base, projects);
  const config = configFor(base, projects, options.settings);
  const app = await App.launch({ config, env: options.env });
  const page = app.main;
  try {
    if (projects.length) await page.see(".composer-input .cm-content");
  } catch (e) {
    await app.quit();
    throw e;
  }
  return {
    app,
    page,
    base,
    project: projects[0],
    projects,
    config,
    async stop() {
      await app.quit();
      cleanup(base);
    },
  };
}

// ── Threads ─────────────────────────────────────────────────────────────────

export interface ThreadSummary {
  id: number;
  row: number | null;
  project: number;
  title: string;
  state: "Idle" | "Running" | "Waiting" | "Done" | "Failed";
  unread: boolean;
  model: string | null;
  blank: boolean;
  hidden: boolean;
  parent: number | null;
  children_running: number;
  queued: number;
}

export interface ProjectView {
  id: number;
  name: string;
  path: string | null;
  folders: string[];
  icon: string | null;
}

export const projectsOf = (page: Page) => page.invoke<ProjectView[]>("projects");

/** The id the app gave the project at `folder`. */
export async function projectId(page: Page, folder: string): Promise<number> {
  const found = (await projectsOf(page)).find((p) => p.path === folder);
  if (!found) throw new Error(`no project at ${folder}`);
  return found.id;
}

/** A project's threads (hand-offs' children too), as the threads list has them. */
export async function threadsOf(page: Page, folder: string): Promise<ThreadSummary[]> {
  return page.invoke<ThreadSummary[]>("threads", { project: await projectId(page, folder) });
}

/** The composer of the chat that's showing. */
export const COMPOSER = '.pane[data-kind="chat"]:not([hidden]) .composer-input';

/** Type a message into the composer and send it with Enter. */
export async function send(page: Page, text: string, composer = COMPOSER) {
  await page.type(composer, text);
  await page.key("enter", `${composer} .cm-content`);
}

/** Click the waiting permission's first (allowing) answer. */
export async function allow(page: Page) {
  await page.click('[data-testid="permission-allow"]');
}

/** Wait for every thread of the project to be at rest. */
export async function settled(page: Page, folder: string, timeout = 30_000) {
  await until("the threads to finish", async () => (await threadsOf(page, folder)).every((t) => t.state !== "Running" && t.state !== "Waiting"), timeout, 120);
}

/** Send a message and see its whole turn through, allowing the edit it asks for. */
export async function turn(page: Page, folder: string, text: string) {
  await send(page, text);
  await allow(page);
  await page.seeText("the build passes", ".chat-transcript");
  await settled(page, folder);
}

export const inProject = (project: string, ...parts: string[]) => path.join(project, ...parts);
