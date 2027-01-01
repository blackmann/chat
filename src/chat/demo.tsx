// The chat at #chat. In the app it runs on the real backend: the window's
// place (or `?thread=<id>`), with a bar to start threads and switch among a
// project's. In a browser (or with `?mock`), IPC is mocked with a recorded
// thread that has every kind of block: #chat, #chat:empty, #chat:find,
// #chat:open (tool calls and thoughts opened), #chat:child, and `?dark`.
import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC } from "@tauri-apps/api/mocks";
import { useEffect, useState } from "react";
import { boot, ipc, useProjects, useThreads, type Block, type ThreadId, type ThreadMeta } from "../ipc";
import { Overlays, toast } from "../ui";
import { ChatView, SubagentView, ThreadPane } from "./index";
import { toggle } from "./ui-state";
import type { ChatActions } from "./context";

const params = new URLSearchParams(location.search);
const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__;
const mocked = !internals?.invoke || params.has("mock");
const scene = location.hash.split(":")[1] ?? "";
const ROOT = "/work/chat";
if (params.has("dark")) document.documentElement.dataset.theme = "dark";
if (params.has("light")) document.documentElement.dataset.theme = "light";

function meta(id: ThreadId, patch: Partial<ThreadMeta> = {}): ThreadMeta {
  return {
    id,
    row: id + 100,
    project: 1,
    title: "Tidy the transcript's tool rows",
    state: "Idle",
    unread: false,
    agent: 0,
    agent_name: "Claude",
    live: true,
    ready: true,
    supports_steering: true,
    settings: [],
    plan: [],
    usage: null,
    cost: null,
    commands: [],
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
    created_at: Date.now() - 3_600_000,
    active_at: Date.now(),
    files: [],
    changes: [],
    tasks: [],
    task: null,
    ...patch,
  };
}

const now = Date.now();
const quote = "comment:" + encodeURIComponent(JSON.stringify({ about: "renders each tool call as one line", text: "Keep the chevron quiet", span: [[[2, 0], 11], [[2, 0], 45]] })).replace(/%20/g, " ");
const recorded: Block[] = [
  { User: { text: `Look at [composer_view.rs](<chip:app-icons/file-code.svg|@src/workspace/composer_view.rs>) and tidy the tool rows.\nKeep it **short**.`, at: now - 3_500_000, from: "Person" } },
  { Thought: "Reading the transcript code\n\nLooking for where tool rows are drawn\n\nPlanning the change" },
  { Text: "The transcript renders each tool call as one line, with its last output line as a quiet detail. See `src/workspace/transcript.rs:566` and [the thread that started it](chat://thread/7)." },
  { Tool: { id: "t1", title: "rg -n tool_block src", kind: "Search", status: "Done", diffs: [], output: "src/workspace/transcript.rs:566:    fn tool_block(\nsrc/workspace/chat.rs:373:        column", locations: [] } },
  { Tool: { id: "t2", title: "src/workspace/transcript.rs", kind: "Read", status: "Done", diffs: [], output: "", locations: [`${ROOT}/src/workspace/transcript.rs`] } },
  { Tool: { id: "t3", title: "cargo test -p chat transcript", kind: "Execute", status: "Failed", diffs: [], output: "   Compiling chat v0.1.0\nerror[E0425]: cannot find value `row` in this scope\n  --> src/workspace/transcript.rs:602:9\nerror: could not compile `chat` due to 1 previous error", locations: [] } },
  { Text: "Here's the change:\n\n```rust\nfn tool_block(&self) -> Div {\n    row().h(px(26.))\n}\n```\n\n| Row | Height |\n| --- | --- |\n| Tool | 26 |\n| Edit | 28 |" },
  {
    Tool: {
      id: "t4",
      title: "Edit transcript.rs",
      kind: "Edit",
      status: "Done",
      diffs: [
        { path: `${ROOT}/src/workspace/transcript.rs`, old: "a\nb\nc\n", new: "a\nB\nc\nd\n" },
        { path: `${ROOT}/src/workspace/tool_rows.rs`, old: null, new: "x\ny\nz\n" },
      ],
      output: "",
      locations: [],
    },
  },
  {
    Tool: {
      id: "t5",
      title: "Check the other views draw the same",
      kind: "Other",
      status: "Done",
      diffs: [],
      output: "All three views draw tool rows the same way.",
      locations: [],
      subagent: { kind: "Explore", prompt: "Find every place that draws a tool row.", blocks: [{ Tool: { id: "s1", title: "rg tool_block", kind: "Search", status: "Done", diffs: [], output: "3 files", locations: [] } }, { Text: "Three places." }] },
    },
  },
  { TurnEnded: { at: now - 3_000_000, worked_ms: 185_000 } },
  { User: { text: `Also this [“renders each tool call…”](<chip:app-icons/message.svg|${quote}>) please`, at: now - 600_000, from: { Thread: { id: 7, title: "Plan the transcript" } } } },
  { Notice: "Claude restarted: the session was reloaded from where it left off." },
  { Permission: { id: 1, title: "Run `cargo fmt --check`?", answers: [{ id: "allow", name: "Allow", allow: true }, { id: "always", name: "Always allow", allow: true }, { id: "deny", name: "Deny", allow: false }], chosen: null, tool: "t6" } },
  { Permission: { id: 2, title: "Write to src/workspace/chat.rs", answers: [], chosen: "Allow", tool: "t7" } },
  {
    Ask: {
      id: 3,
      message: "How should folded runs read?",
      questions: [
        { field: "style", title: "Style", prompt: "Pick one", kind: { Single: [{ value: "sentence", label: "As a sentence", description: "Thought, read 2 files, ran 3 commands" }, { value: "counts", label: "As counts", description: null }] }, required: true },
        { field: "icons", title: "Icons", prompt: null, kind: "Yes", required: false },
        { field: "note", title: "Anything else", prompt: "A note for the agent", kind: "Text", required: false },
      ],
      picks: { style: ["sentence"] },
      outcome: null,
    },
  },
  { Ask: { id: 4, message: "Ship it?", questions: [], picks: {}, outcome: { Answered: [["Ship it?", "Yes"]] } } },
  { SignIn: { agent: "Codex", command: "codex login" } },
  { Handoff: { from: "Claude", to: "Codex", at: now - 60_000, brief: "" } },
  { Thought: "Checking the footer\n\nLooking at queued messages" },
  { Tool: { id: "t8", title: "pnpm build", kind: "Execute", status: "Running", diffs: [], output: "vite v8 building for production...", locations: [] } },
];

const threads = new Map<ThreadId, { meta: ThreadMeta; blocks: Block[] }>();
if (mocked) {
  threads.set(1, {
    meta: meta(1, {
      state: scene === "empty" ? "Idle" : "Running",
      queued: [{ shown: "And run the tests after.", from: "Person" }],
      problem: scene === "empty" ? null : "The agent stopped: it ran out of context.",
      retries: scene === "empty" ? [] : ["continue", "resend"],
      changes: [{ path: `${ROOT}/src/workspace/transcript.rs`, created: false, adds: 12, dels: 3 }],
      tasks: [{ id: 1, parent: 101, child: 102, prompt: "Review it", role: "review", status: "running", result: null, delivery: "owed", created_at: now, ended_at: null }],
    }),
    blocks: scene === "empty" ? [] : recorded,
  });
  threads.set(2, {
    meta: meta(2, { title: "Review the tool rows", state: "Waiting", row: 102, parent: 101 }),
    blocks: [{ User: { text: "Review the change to the tool rows.", at: now, from: "Chat" } }, { Permission: { id: 9, title: "Read src/workspace/transcript.rs", answers: [{ id: "a", name: "Allow", allow: true }, { id: "d", name: "Deny", allow: false }], chosen: null, tool: "x" } }],
  });
  mockConvertFileSrc("macos");
  mockIPC(
    (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "watch_thread": {
          const t = threads.get(a.thread as number)!;
          return { seq: 0, meta: t.meta, blocks: t.blocks };
        }
        case "thread_place":
          return a.row === 102 ? { project: 1, thread: 2 } : a.row === 101 ? { project: 1, thread: 1 } : null;
        case "get_settings":
          return { agents: [{ name: "Claude", command: "claude", args: [] }], activity: params.get("activity") ?? "summary" };
        case "projects":
          return [{ id: 1, key: "chat", name: "chat", path: ROOT, folders: [], icon: null, icon_drawn: null, hue: null, stale: false, folded: false, unread: false, running: false, waiting: false, last_active: null }];
        case "resolve_link":
          return { path: `${ROOT}/${a.url}`, lines: null, exists: true, file: true };
        case "paths_are_files":
          return (a.paths as string[]).map(() => false);
        case "diff_target":
          return [true, true];
        case "ask_pick": {
          const t = threads.get(a.thread as number)!;
          t.blocks = t.blocks.map((b) => {
            if (typeof b !== "object" || !("Ask" in b) || b.Ask.id !== a.ask) return b;
            const field = a.field as string;
            const value = a.value as string;
            const q = b.Ask.questions.find((q) => q.field === field);
            const now = b.Ask.picks[field] ?? [];
            const multi = !!q && typeof q.kind === "object" && "Multi" in q.kind;
            const next = multi ? (now.includes(value) ? now.filter((v) => v !== value) : [...now, value]) : [value];
            return { Ask: { ...b.Ask, picks: { ...b.Ask.picks, [field]: next } } };
          });
          const index = t.blocks.findIndex((b) => typeof b === "object" && "Ask" in b && b.Ask.id === a.ask);
          void emit(`thread:${a.thread}`, { id: a.thread, seq: ++seq, meta: null, blocks: [{ index, block: t.blocks[index] }], len: t.blocks.length });
          return null;
        }
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
let seq = 0;

const actions: ChatActions = {
  openFile: (path, lines) => toast({ title: `Open ${path}${lines ? `:${lines[0]}-${lines[1]}` : ""}` }),
  openDiff: (_t, path) => toast({ title: `Diff of ${path}` }),
  openSubagent: (_t, tool) => (location.hash = `#chat:subagent:${tool}`),
  openThread: (row) => toast({ title: `Open thread ${row}` }),
  openChild: (row) => toast({ title: `Open child ${row} beside` }),
  openCanvas: (folder) => toast({ title: `Open canvas ${folder}` }),
  reviewChanges: () => toast({ title: "Review changes" }),
  threadTitle: (row) => (row === 7 ? "Plan the transcript" : null),
};

export function ChatDemo() {
  return mocked ? <Mocked /> : <Live />;
}

let opened = false;

function Mocked() {
  useEffect(() => {
    // Once, though StrictMode runs effects twice.
    if (scene === "open" && !opened) {
      opened = true;
      for (const k of ["summary:1:3", "tool:1:5", "thought:1:1", "summary:1:1"]) toggle(k);
    }
    if (scene === "find")
      setTimeout(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", metaKey: true, ctrlKey: !navigator.platform.includes("Mac"), bubbles: true }));
        setTimeout(() => {
          const input = document.querySelector<HTMLInputElement>("[data-find-input]");
          if (!input) return;
          const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
          set.call(input, "tool");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }, 100);
      }, 300);
  }, []);
  const sub = location.hash.split(":")[2];
  return (
    <div style={{ height: "100vh", display: "flex", background: "var(--background)" }}>
      <div style={{ flex: 1, minWidth: 0 }}>{scene === "subagent" && sub ? <SubagentView threadId={1} toolId={sub} actions={actions} /> : <ChatView threadId={1} actions={actions} escInterrupts />}</div>
      {scene === "child" && (
        <div style={{ width: 420, borderLeft: "1px solid var(--border)" }}>
          <ThreadPane row={102} actions={actions} />
        </div>
      )}
      <Overlays />
    </div>
  );
}

function Live() {
  const [thread, setThread] = useState<ThreadId | null>(params.has("thread") ? Number(params.get("thread")) : null);
  const [project, setProject] = useState<number | null>(null);
  const projects = useProjects();
  const list = useThreads(project);
  useEffect(() => {
    boot()
      .then(async (b) => {
        const place = b.place;
        const p = place?.project ?? b.projects[0]?.id ?? null;
        setProject(p);
        if (thread === null) setThread(place?.thread ?? (p !== null ? await ipc.openProject(p) : null));
      })
      .catch((e) => toast({ title: String(e), tone: "failed" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (thread !== null) ipc.showThread(thread).catch(() => {});
  }, [thread]);
  // A self-driven run (VITE_HARNESS=chat-auto): a prompt to the agent, its permission allowed
  // by the card's own button, and what the chat shows written to report.txt beside the project.
  useEffect(() => {
    if (import.meta.env.VITE_HARNESS !== "chat-auto" || project === null) return;
    const dir = projects.find((p) => p.id === project)?.path;
    if (!dir) return;
    let live = true;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      const id = await ipc.newThread(project);
      setThread(id);
      await wait(1500);
      await ipc.sendMessage(id, { text: "Show me everything, then edit src/main.rs", chips: [] });
      const notes: string[] = [];
      for (let i = 0; i < 40 && live; i++) {
        await wait(500);
        const allow = document.querySelector<HTMLButtonElement>('[data-testid="permission-allow"]');
        if (allow) {
          notes.push(`allowed: ${allow.closest(".chat-permission")?.textContent}`);
          allow.click();
        }
      }
      const rows = document.querySelectorAll("[data-row]").length;
      const report = [`rows drawn: ${rows}`, ...notes, "---", document.querySelector('[data-testid="chat"]')?.textContent ?? "(no chat)"].join("\n");
      await ipc.writeFile(`${dir}/../report.txt`, report);
    })().catch((e) => ipc.writeFile(`${dir}/../report.txt`, `failed: ${e}`));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, projects.length]);
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column", background: "var(--background)" }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 10px", borderBottom: "1px solid var(--border)", background: "var(--chrome)" }}>
        <select value={project ?? ""} onChange={(e) => setProject(Number(e.target.value))}>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={thread ?? ""} onChange={(e) => setThread(Number(e.target.value))}>
          {(list ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.title || "New thread"}
            </option>
          ))}
        </select>
        <button type="button" onClick={() => project !== null && ipc.newThread(project).then(setThread)}>
          New thread
        </button>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChatView threadId={thread} actions={{ ...actions, openThread: (row) => ipc.threadPlace(row).then((p) => p && setThread(p.thread)) }} escInterrupts />
      </div>
      <Overlays />
    </div>
  );
}
