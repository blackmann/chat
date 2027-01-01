// The composer with made-up threads, for checking its look against the GPUI
// app. Open with #composer; #composer:mention and #composer:command type into
// the first one, to show its menus. Outside the app, IPC is mocked.
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { useEffect } from "react";
import { composerBus } from "../chat/bus";
import type { Setting, Settings, ThreadMeta, ThreadState } from "../ipc/types";
import { Overlays } from "../ui";
import "../ui/ui.css";
import { Composer } from "./composer";
import { commentChip, fileLinesChip, pathChip, quoteChip } from "./doc";
import type { Candidate } from "./fuzzy";

const ROOT = "/Users/me/chat";

const settingsOf = (): Setting[] => [
  {
    id: "mode",
    name: "Mode",
    role: "mode",
    current: "default",
    choices: [
      { id: "default", name: "Default", detail: "Asks before editing files or running commands" },
      { id: "acceptEdits", name: "Accept edits", detail: "Edits files without asking; asks before commands" },
      { id: "plan", name: "Plan", detail: "Reads and plans; changes nothing" },
    ],
  },
  { id: "model", name: "Model", role: "model", current: "opus", choices: [{ id: "opus", name: "Opus 4.5", detail: null }, { id: "sonnet", name: "Sonnet 4.5", detail: null }] },
  {
    id: "effort",
    name: "Effort",
    role: "effort",
    current: "high",
    choices: ["low", "medium", "high", "xhigh", "max"].map((id, i) => ({ id, name: ["Low", "Medium", "High", "Extra high", "Max"][i], detail: null })),
  },
];

function meta(id: number, state: ThreadState, extra: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id,
    row: id,
    project: 1,
    title: "Thread",
    state,
    unread: false,
    agent: 0,
    agent_name: "Claude Code",
    live: true,
    ready: true,
    supports_steering: true,
    settings: settingsOf(),
    plan: [],
    usage: null,
    cost: null,
    commands: [
      ["compact", "Clear history but keep a summary in context"],
      ["review", "Review the current changes"],
    ],
    problem: null,
    queued: [],
    worktrees: {},
    retries: [],
    interrupted: false,
    awaiting_user: false,
    unloaded: false,
    parent: null,
    root: null,
    hidden: false,
    turn_began: null,
    created_at: null,
    active_at: null,
    files: [],
    changes: [],
    tasks: [],
    task: null,
    ...extra,
  };
}

// Light's threads are 1–5, dark's 11–15.
const threads = new Map<number, ThreadMeta>();
for (const base of [0, 10]) {
  threads.set(base + 1, meta(base + 1, "Idle"));
  threads.set(base + 2, meta(base + 2, "Running"));
  threads.set(base + 3, meta(base + 3, "Idle", { interrupted: true, live: true, ready: false }));
  threads.set(base + 4, meta(base + 4, "Idle"));
  threads.set(base + 5, meta(base + 5, "Idle"));
}

const settings = {
  agents: [
    { name: "Claude Code", command: "claude-code-acp", args: [] },
    { name: "Codex", command: "codex-acp", args: [] },
    { name: "Gemini", command: "gemini", args: ["--experimental-acp"] },
  ],
  agent: 0,
  follow_up_mode: "steer",
} as unknown as Settings;

const files = ["src/main.rs", "src/workspace/mentions.rs", "src/workspace/composer_view.rs", "crates/widgets/src/composer.rs", "crates/widgets/src/composer/doc.rs", "README.md", "assets/hero.png"];
const index: Candidate[] = [
  ...files.map((rel) => {
    const at = rel.lastIndexOf("/");
    return { label: rel.slice(at + 1), detail: at < 0 ? "" : rel.slice(0, at), sent: `@${rel}`, path: `${ROOT}/${rel}`, kind: "file" };
  }),
  { label: "src", detail: "", sent: "@src", path: `${ROOT}/src`, kind: "dir" },
  { label: "Composer", detail: "crates/widgets/src/composer.rs:58", sent: "`Composer` (@crates/widgets/src/composer.rs:58)", path: `${ROOT}/crates/widgets/src/composer.rs`, kind: "struct" },
  { label: "mention_matches", detail: "src/workspace/mentions.rs:790", sent: "`mention_matches` (@src/workspace/mentions.rs:790)", path: `${ROOT}/src/workspace/mentions.rs`, kind: "fn" },
];

let seq = 100;
if (!("__TAURI_INTERNALS__" in window) || !(window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__?.invoke) {
  mockConvertFileSrc("macos");
  mockIPC(
    (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "watch_thread": {
          const m = threads.get(a.thread as number)!;
          return { seq: 0, meta: m, blocks: a.thread === 1 || a.thread === 11 ? [] : [{ Text: "Earlier work" }] };
        }
        case "get_settings":
          return settings;
        case "projects":
          return [{ id: 1, key: "chat", name: "chat", path: ROOT, folders: [], icon: null, icon_drawn: null, hue: null, stale: false, folded: false, unread: false, running: false, waiting: false, last_active: null }];
        case "mention_index":
          return new Promise((resolve) => setTimeout(() => resolve(index), 400));
        case "setting_defaults":
          return [["effort", "medium"]];
        case "set_setting": {
          const m = threads.get(a.thread as number)!;
          const next = { ...m, settings: m.settings.map((s) => (s.id === a.setting ? { ...s, current: a.choice as string } : s)) };
          threads.set(m.id, next);
          void emit(`thread:${m.id}`, { id: m.id, seq: ++seq, meta: next, blocks: [], len: m.id === 1 || m.id === 11 ? 0 : 1 });
          return null;
        }
        case "paste_attachments":
        case "send_message":
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}

function seed(base: number) {
  const t = base + 1;
  composerBus.setText(t, "Tidy how ");
  composerBus.insertChip(t, pathChip(`${ROOT}/src/workspace/composer_view.rs`, ROOT));
  composerBus.type(t, "lays out the footer, see ");
  composerBus.insertChip(t, fileLinesChip(`${ROOT}/crates/widgets/src/composer.rs`, ROOT, 36, 44, "const CHIP_PAD_LEFT: f32 = 8.;"));
  composerBus.insertChip(t, commentChip(quoteChip("The composer sits low in the window"), "The composer sits low in the window", "So its menus open upward."));
  composerBus.insertChip(t, { ...pathChip(`${ROOT}/assets/hero.png`, ROOT) });
  composerBus.setText(base + 2, "Also check the stop button while busy");
  composerBus.setText(base + 4, "/prototype a login screen");
}

export function ComposerDemo() {
  const scenario = location.hash.split(":")[1];
  useEffect(() => {
    seed(0);
    seed(10);
    if (scenario) {
      // Typed into the first composer, to show a menu.
      setTimeout(() => {
        composerBus.setText(1, "");
        composerBus.type(1, scenario === "command" ? "/" : "Look at @comp");
      }, 50);
    }
  }, []);
  return (
    <div className="composer-demo">
      {[0, 10].map((base) => (
        <div key={base} className={`composer-demo-column ${base ? "theme-dark" : "theme-light"}`}>
          <div className="composer-demo-label">Idle, with chips</div>
          <Composer threadId={base + 1} projectId={1} />
          <div className="composer-demo-label">Running</div>
          <Composer threadId={base + 2} projectId={1} />
          <div className="composer-demo-label">Interrupted, connecting</div>
          <Composer threadId={base + 3} projectId={1} />
          <div className="composer-demo-label">A command</div>
          <Composer threadId={base + 4} projectId={1} />
          <div className="composer-demo-label">Child tab</div>
          <Composer threadId={base + 5} projectId={1} variant="child" />
        </div>
      ))}
      <style>{`
        .composer-demo { display: flex; height: 100vh; overflow: auto; }
        .composer-demo-column { flex: 1; display: flex; flex-direction: column; gap: 10px; padding: 24px 28px; background: var(--background); color: var(--text); }
        .composer-demo-column:first-child { padding-top: ${scenario ? 300 : 24}px; }
        .composer-demo-column:last-child { padding-top: ${scenario ? 300 : 24}px; }
        .composer-demo-label { font-size: var(--ui-12); color: var(--muted); margin-top: 8px; }
      `}</style>
      <Overlays />
    </div>
  );
}
