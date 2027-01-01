// A made-up repository behind mocked commands, for the #git demo in a plain
// browser: a branch with staged, unstaged, untracked, conflicted and
// submodule changes, a stash, and a history with merges. Staging, committing
// and the rest change it, and push it as the backend would.
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { Diff, Entry, Graph, GraphRow, LogCommit, Operation, Seg, Snapshot } from "./types";

const now = Math.floor(Date.now() / 1000);

const OLD = `import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";

/** A checkout's reading. */
export function readStore(folder: string) {
  return reads.get(folder);
}

export function failed(folder: string, output: string) {
  toast({ title: "Failed", detail: output });
}
`;
const NEW = `import { listen } from "@tauri-apps/api/event";
import { useMemo, useRef, useSyncExternalStore } from "react";

/** A checkout's reading, watched while some view subscribes. */
export function readStore(folder: string) {
  let reading = reads.get(folder);
  if (!reading) reads.set(folder, (reading = new Reading(folder)));
  return reading;
}

export function failed(folder: string, failure: GitFailure) {
  failures.set(folder, { ...failure, at: new Date() });
  toast({ title: \`\${failure.what} failed\`, detail: failure.summary, tone: "failed" });
}
`;
const CONFLICT = `[package]
name = "chat"
<<<<<<< HEAD
version = "0.4.0"
edition = "2024"
=======
version = "0.3.9"
edition = "2021"
>>>>>>> origin/main

[dependencies]
serde = "1"
<<<<<<< HEAD
tauri = "2"
=======
gpui = "0.3"
>>>>>>> origin/main
`;

const entry = (path: string, index: string, worktree: string, staged: [number, number] | null, unstaged: [number, number] | null, extra: Partial<Entry> = {}): Entry => ({
  path,
  original: null,
  index,
  worktree,
  staged_stat: staged,
  unstaged_stat: unstaged,
  submodule: null,
  ...extra,
});

function fixture(root: string): Snapshot {
  return {
    root,
    git_dir: `${root}/.git`,
    branch: "tauri-port",
    entries: [
      entry("Cargo.toml", "U", "U", null, null),
      entry("src/git/changes-page.tsx", "A", " ", [612, 0], null),
      entry("src/git/store.ts", "M", "M", [180, 12], [24, 9]),
      entry("src-tauri/src/git.rs", "A", " ", [540, 0], null),
      entry("src-tauri/src/lib.rs", " ", "M", null, [22, 1]),
      entry("assets/icon.png", " ", "M", null, null),
      entry("src/git/git.css", "?", "?", null, [780, 0]),
      entry("README.md", " ", "D", null, [0, 41]),
      entry("vendor/gpui-kit", " ", "M", null, null, { submodule: { modified: true, untracked: false, ahead: 2, behind: 0, unstaged_commit: true } }),
    ],
    upstream: "origin/tauri-port",
    ahead: 2,
    behind: 1,
    state: null,
    last_commit: { message: "feat(git): watch checkouts and push snapshots\n\nThe Changes page hears of every change instead of asking.", has_parent: true, files: [] },
    worktrees: [
      { path: root, branch: "main" },
      { path: `${root}-tauri-port`, branch: "tauri-port" },
    ],
    stashes: [
      { index: 0, message: "try another confetti curve", branch: "tauri-port", when: "2 hours ago" },
      { index: 1, message: "wip commit graph", branch: "main", when: "3 days ago" },
    ],
    local_branches: ["tauri-port", "main", "feat/lsp", "fix/toasts-under-wry"],
    detached: false,
    submodules: [`${root}/vendor/gpui-kit`],
    head_branches: [],
    remote_branches: ["origin/main", "origin/tauri-port", "origin/release/0.3"],
  };
}

// ── History ─────────────────────────────────────────────────────────────────

const PEOPLE = [
  ["De-Great Yartey", "1234+blackmann@users.noreply.github.com"],
  ["Ada Lovelace", "ada@example.com"],
  ["Grace Hopper", "grace@example.com"],
] as const;
const SUBJECTS = [
  "feat(git): split the weekly bar into rounded pieces",
  "fix(composer): keep chips when pasting",
  "refactor(core): drop gpui from the core crate",
  "feat(workspace): list all open tabs",
  "docs: note the Tauri port's contracts",
  "perf(graph): lay out lanes once per read",
  "test(git): cover stash pop with conflicts",
  "chore: bump tauri to 2.9",
  "fix(lsp): restart servers that exit",
  "feat(browser): annotations on pages",
];

function history(): LogCommit[] {
  const out: LogCommit[] = [];
  const sha = (i: number) => (i.toString(16).padStart(4, "0") + "9f3c2a71be0d4e5f8a6b7c9d1e2f3a4b5c6d").slice(0, 40);
  for (let i = 0; i < 60; i++) {
    const [author, email] = PEOPLE[i % 3];
    let parents = [sha(i + 1)];
    // A side branch merged back every so often.
    if (i % 9 === 2) parents = [sha(i + 1), sha(i + 3)];
    if (i === 59) parents = [];
    out.push({ sha: sha(i), parents, author, email, time: now - i * 5400 - 600, subject: SUBJECTS[i % SUBJECTS.length], refs: [] });
  }
  out[0].refs = [
    { name: "tauri-port", kind: "head" },
    { name: "origin/tauri-port", kind: "remote" },
  ];
  out[3].refs = [{ name: "main", kind: "branch" }, { name: "origin/main", kind: "remote" }];
  out[7].refs = [{ name: "v0.3.0", kind: "tag" }];
  return out;
}

/** As core::graph::layout lays commits out. */
function layout(commits: LogCommit[]): Graph {
  let lanes: ([string, number] | null)[] = [];
  let next = 0;
  const rows: GraphRow[] = [];
  let widest = 0;
  const free = () => {
    const i = lanes.findIndex((l) => l === null);
    if (i >= 0) return i;
    lanes.push(null);
    return lanes.length - 1;
  };
  for (const { sha, parents } of commits) {
    const waiting = lanes.flatMap((l, i) => (l && l[0] === sha ? [i] : []));
    let lane: number, color: number;
    if (waiting.length) [lane, color] = [waiting[0], lanes[waiting[0]]![1]];
    else [lane, color] = [free(), next++];
    const before = lanes.length;
    const segs: Seg[] = [];
    lanes.forEach((l, i) => l && segs.push(l[0] === sha ? { kind: "join", from: i, color: l[1] } : { kind: "pass", lane: i, color: l[1] }));
    for (const i of waiting) lanes[i] = null;
    parents.forEach((parent, k) => {
      if (k === 0) {
        lanes[lane] = [parent, color];
        segs.push({ kind: "leave", to: lane, color });
        return;
      }
      const i = lanes.findIndex((l) => l && l[0] === parent);
      if (i >= 0) segs.push({ kind: "leave", to: i, color: lanes[i]![1] });
      else {
        const j = free();
        lanes[j] = [parent, next];
        segs.push({ kind: "leave", to: j, color: next++ });
      }
    });
    widest = Math.max(widest, before, lanes.length, lane + 1);
    while (lanes.length && lanes[lanes.length - 1] === null) lanes = lanes.slice(0, -1);
    rows.push({ lane, color, merge: parents.length > 1, segs });
  }
  return { rows, lanes: widest };
}

// ── Commands ────────────────────────────────────────────────────────────────

const settings = { commit_box_height: null as number | null, confetti: "button", image_diff_stacked: false, agents: [], agent: 0 };

export async function install(root: string) {
  let snap = fixture(root);
  const commits = history();
  const keyOf = async (folder: string) => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(folder));
    return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
  };
  const key = await keyOf(root);
  const push = () => emit(`git:${key}`, { folder: root, key, snapshot: snap, error: null });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const rel = (p: string) => (p.startsWith(root + "/") ? p.slice(root.length + 1) : p);

  const operate = async (op: Operation) => {
    await sleep(op.kind === "push" || op.kind === "sync" ? 900 : 150);
    const e = snap.entries;
    switch (op.kind) {
      case "stage":
        snap = { ...snap, entries: e.map((x) => (op.value.includes(x.path) ? { ...x, index: x.index === "?" ? "A" : x.worktree === "D" ? "D" : "M", worktree: " ", staged_stat: x.unstaged_stat ?? x.staged_stat, unstaged_stat: null } : x)) };
        break;
      case "unstage":
        snap = { ...snap, entries: e.map((x) => (op.value.includes(x.path) ? { ...x, index: " ", worktree: x.index === "A" ? "?" : "M", unstaged_stat: x.staged_stat, staged_stat: null } : x)).map((x) => (x.worktree === "?" ? { ...x, index: "?" } : x)) };
        break;
      case "commit":
        if (!op.value.trim()) throw { what: "Commit", output: "Enter a commit message.", summary: "Enter a commit message.", conflicts: 0 };
        snap = { ...snap, ahead: snap.ahead + 1, last_commit: { message: op.value, has_parent: true, files: [] }, entries: e.filter((x) => x.worktree !== " ").map((x) => ({ ...x, index: x.index === "?" ? "?" : " ", staged_stat: null })) };
        break;
      case "push":
        throw { what: "Push", output: "To github.com:blackmann/chat.git\n ! [rejected]        tauri-port -> tauri-port (fetch first)\nerror: failed to push some refs to 'github.com:blackmann/chat.git'\nhint: Updates were rejected because the remote contains work that you do not\nhint: have locally.", summary: "failed to push some refs to 'github.com:blackmann/chat.git'", conflicts: 0 };
      case "sync":
        snap = { ...snap, ahead: 0, behind: 0 };
        push();
        return { pull_request: { branch: "tauri-port", url: "https://github.com/blackmann/chat/compare/main...tauri-port?expand=1", merge_request: false } };
      case "discard":
        snap = { ...snap, entries: e.filter((x) => !op.value.entries.some((d) => d.path === x.path)) };
        break;
      case "stash_drop":
        snap = { ...snap, stashes: snap.stashes.filter((s) => s.index !== op.value) };
        break;
      case "take_side":
        snap = { ...snap, entries: e.filter((x) => !op.value.paths.includes(x.path)) };
        break;
    }
    push();
    return { pull_request: null };
  };

  const diff = (path: string, staged: boolean): Diff => {
    if (path === "Cargo.toml") return { kind: "conflict", text: CONFLICT };
    if (path === "assets/icon.png") {
      const dot = (color: string) =>
        btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="22" fill="${color}"/></svg>`);
      return { kind: "image", old: { format: "svg", bytes: dot("#74ade8") }, new: { format: "svg", bytes: dot("#e5c07b") } };
    }
    if (path === "README.md") return { kind: "text", old: "# Chat\n\nA better vibecoding IDE.\n", new: "" };
    return staged ? { kind: "text", old: OLD, new: NEW } : { kind: "text", old: NEW, new: NEW.replace("failures.set", "failures.set // kept for the output tab\n  failures.set").replace('tone: "failed"', 'tone: "failed", actions: view') };
  };

  mockIPC(
    async (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "git_watch":
          return { folder: a.folder, key: await keyOf(a.folder as string), snapshot: a.folder === root ? snap : null, error: a.folder === root ? null : "fatal: not a git repository (or any of the parent directories): .git" };
        case "git_unwatch":
        case "git_refresh":
        case "watch_file":
        case "unwatch_file":
          return null;
        case "git_fetch_quietly":
          return false;
        case "git_operate":
          return operate(a.operation as Operation);
        case "git_diff":
          return diff((a.entry as Entry).path, a.staged as boolean);
        case "git_resolve_conflict":
          return (a.shown as string).replace(/<<<<<<< HEAD\n([\s\S]*?)=======\n[\s\S]*?>>>>>>> origin\/main\n/, "$1");
        case "git_log": {
          const shown = a.branch ? commits.slice(0, 20) : commits;
          return { tips: "t", commits: shown, graph: layout(shown), branches: [...snap.local_branches, ...snap.remote_branches] };
        }
        case "git_commit_detail": {
          const c = commits.find((c) => c.sha === a.sha) ?? commits[0];
          return {
            ...c,
            message: `${c.subject}\n\nEvery repository is watched once, however many views show it,\nand pushed only when what git status says changed.`,
            files: [
              { path: "src-tauri/src/git.rs", old_path: null, status: "M", stat: [48, 12] },
              { path: "src/git/store.ts", old_path: null, status: "A", stat: [210, 0] },
              { path: "src/git/old-panel.tsx", old_path: null, status: "D", stat: [0, 95] },
            ],
          };
        }
        case "git_commit_diff":
          return { kind: "text", old: OLD, new: NEW };
        case "git_write_message":
          await sleep(1500);
          return "feat(git): port the Changes page to React\n\nSections, the commit box and the sync button as the GPUI panel drew them.";
        case "git_remote_link":
          return "https://github.com/blackmann/chat/blob/main/" + rel(a.file as string);
        case "get_settings":
          return settings;
        case "update_settings":
          Object.assign(settings, a.patch);
          emit("settings", settings);
          return null;
      }
      return null;
    },
    { shouldMockEvents: true },
  );
}
