// The transcript's logic, without drawing: which rows the blocks show as
// (activity folded as the settings say), the sentence a folded run reads as,
// and how times and durations are told. transcript.rs's pure parts.
import type { Block, Message, Settings, Task, ToolCall, ToolKind, ToolStatus } from "../ipc";

export type Activity = Settings["activity"];

/** One row of a transcript: a block, or the line a folded run (`start..end`) shows as. */
export type Row = { kind: "block"; index: number } | { kind: "summary"; start: number; end: number };

/** A row's key, stable while it shows the same thing. */
export const rowKey = (row: Row) => (row.kind === "block" ? `b${row.index}` : `s${row.start}`);
/** The first block a row shows. */
export const rowBlock = (row: Row) => (row.kind === "block" ? row.index : row.start);

// ── Blocks ──────────────────────────────────────────────────────────────────

export const userOf = (b: Block): Message | null => ("User" in (b as object) ? (b as { User: Message }).User : null);
export const toolOf = (b: Block): ToolCall | null => (typeof b === "object" && "Tool" in b ? b.Tool : null);
export const thoughtOf = (b: Block): string | null => (typeof b === "object" && "Thought" in b ? b.Thought : null);
export const textOf = (b: Block): string | null => (typeof b === "object" && "Text" in b ? b.Text : null);

/** Thinking and tool calls: what the activity setting folds or hides. Edits
 *  that carry a diff are results, and a subagent is work handed off: they stay. */
export function isActivity(block: Block): boolean {
  if (thoughtOf(block) !== null) return true;
  const tool = toolOf(block);
  return !!tool && tool.diffs.length === 0 && !tool.subagent;
}

/** Each run of consecutive activity blocks, as [start, end). */
export function activityRuns(blocks: Block[]): [number, number][] {
  const runs: [number, number][] = [];
  let start: number | null = null;
  blocks.forEach((block, i) => {
    const activity = isActivity(block);
    if (activity && start === null) start = i;
    else if (!activity && start !== null) {
      runs.push([start, i]);
      start = null;
    }
  });
  if (start !== null) runs.push([start, blocks.length]);
  return runs;
}

/**
 * The rows `blocks` show as: runs of thinking and tool calls fold once
 * something follows them (the run the agent is still in stays open while
 * `live`), into a summary line, followed by the run when `open` says so.
 * Hidden, they're left out.
 */
export function rowPlan(blocks: Block[], live: boolean, mode: Activity, open: (start: number) => boolean): Row[] {
  const folds = new Map<number, number>();
  if (mode !== "visible") {
    for (const [start, end] of activityRuns(blocks)) {
      if (end < blocks.length || !live || mode === "hidden") folds.set(start, end);
    }
  }
  const rows: Row[] = [];
  let i = 0;
  while (i < blocks.length) {
    const end = folds.get(i);
    if (end !== undefined) {
      if (mode === "hidden") {
        i = end;
        continue;
      }
      rows.push({ kind: "summary", start: i, end });
      if (!open(i)) {
        i = end;
        continue;
      }
    }
    rows.push({ kind: "block", index: i });
    i++;
  }
  return rows;
}

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);

/** One line for a run of activity, in the order things first happened:
 *  "Ran 5 commands, read 4 files", "Read md.rs, ran 8 commands, 1 failed". */
export function activitySummary(blocks: Block[]): string {
  type Part = "thought" | ToolKind;
  const parts: [Part, number][] = [];
  let read: string | null = null;
  let failed = 0;
  for (const block of blocks) {
    let part: Part;
    const tool = toolOf(block);
    if (thoughtOf(block) !== null) part = "thought";
    else if (tool) {
      if (tool.status === "Failed") failed++;
      switch (tool.kind) {
        case "Think":
          part = "thought";
          break;
        case "Read":
          read = tool.locations[0] ? baseName(tool.locations[0]) || null : null;
          part = "Read";
          break;
        case "Search":
        case "Execute":
        case "Fetch":
          part = tool.kind;
          break;
        default:
          part = "Other";
      }
    } else continue;
    const found = parts.find(([p]) => p === part);
    if (found) found[1]++;
    else parts.push([part, 1]);
  }
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const words = parts.map(([part, n]) => {
    switch (part) {
      case "thought":
        return "thought";
      case "Read":
        return n === 1 && read ? `read ${read}` : `read ${count(n, "file", "files")}`;
      case "Search":
        return `ran ${count(n, "search", "searches")}`;
      case "Execute":
        return `ran ${count(n, "command", "commands")}`;
      case "Fetch":
        return `fetched ${count(n, "page", "pages")}`;
      default:
        return `used ${count(n, "tool", "tools")}`;
    }
  });
  if (failed > 0) words.push(`${failed} failed`);
  const line = words.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** Thought updates arrive as short lines split by blank ones; blanks are spacing. */
export function thoughtLines(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.length ? lines : [""];
}

// ── Tools ───────────────────────────────────────────────────────────────────

/** Every tool call in `blocks`, a subagent's calls right after the call that started it. */
export function tools(blocks: Block[]): ToolCall[] {
  const out: ToolCall[] = [];
  const walk = (blocks: Block[]) => {
    for (const b of blocks) {
      const t = toolOf(b);
      if (!t) continue;
      out.push(t);
      if (t.subagent) walk(t.subagent.blocks);
    }
  };
  walk(blocks);
  return out;
}

const busy = (s: ToolStatus) => s === "Pending" || s === "Running";

/** A subagent call still at work: the call itself, or one of its own calls. */
export function working(tool: ToolCall): boolean {
  return busy(tool.status) || (!!tool.subagent && tools(tool.subagent.blocks).some((t) => busy(t.status)));
}

/** The subagent call `id` in the blocks or any subagent's, latest first. */
export function findSubagent(blocks: Block[], id: string): ToolCall | null {
  return (
    tools(blocks)
      .reverse()
      .find((t) => t.id === id && !!t.subagent) ?? null
  );
}

export const subagentTitle = (tool: ToolCall) => (tool.title.trim() ? tool.title : "Subagent");

/** Lines added and removed going from `old` to `now`, as model.rs's `count` does: by lines, LCS. */
export function countLines(old: string, now: string): [number, number] {
  const a = old ? old.split("\n") : [];
  const b = now ? now.split("\n") : [];
  if (a.length && a[a.length - 1] === "") a.pop();
  if (b.length && b[b.length - 1] === "") b.pop();
  // Trim what's the same at both ends; most edits are small.
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  if (!x.length || !y.length) return [y.length, x.length];
  // Too big to compare line by line: count it all as changed.
  if (x.length * y.length > 4_000_000) return [y.length, x.length];
  let prev = new Uint32Array(y.length + 1);
  let cur = new Uint32Array(y.length + 1);
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  const same = prev[y.length];
  return [y.length - same, x.length - same];
}

/** The picture a line of tool output is, `![alt](<path>)` or `![alt](path)`, when absolute. */
export function imageLine(line: string): string | null {
  const m = /^!\[[^\]]*\]\((.*)\)$/.exec(line.trim());
  if (!m) return null;
  let target = m[1];
  if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
  if (target.startsWith("file://")) target = decodeURIComponent(target.slice("file://".length));
  const absolute = target.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(target);
  return absolute ? target : null;
}

/** A tool's output without the lines that are pictures that `isFile` says are there, and those pictures in order. */
export function outputImages(output: string, isFile: (path: string) => boolean): { text: string; pictures: string[] } {
  const pictures: string[] = [];
  const rest: string[] = [];
  for (const line of output.split("\n")) {
    const path = imageLine(line);
    if (path && isFile(path)) pictures.push(path);
    else rest.push(line);
  }
  if (!pictures.length) return { text: output, pictures };
  // Drop the blank lines left where the pictures were.
  let text = rest.join("\n").trim();
  while (text.includes("\n\n\n")) text = text.replaceAll("\n\n\n", "\n\n");
  return { text, pictures };
}

/** Tabs as spaces to the next stop of `width` (the settings' tab width), as the old syntax module's `expand_tabs`. */
export function expandTabs(line: string, width = 4): string {
  if (!line.includes("\t")) return line;
  let out = "";
  for (const c of line) out += c === "\t" ? " ".repeat(width - (out.length % width)) : c;
  return out;
}

/** How much of a tool's output an opened call shows: the end, where results are. */
export const TOOL_OUTPUT_LINES = 200;

/** The last lines of `output`, and how many came before them. */
export function outputTail(output: string, tabWidth = 4): { lines: string[]; hidden: number } {
  const all = output ? output.split("\n").map((l) => expandTabs(l, tabWidth)) : [];
  const hidden = Math.max(0, all.length - TOOL_OUTPUT_LINES);
  return { lines: all.slice(hidden), hidden };
}

// ── Times ───────────────────────────────────────────────────────────────────

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When something happened, as briefly as can be told from `now`: the time of
 *  day today, then "Yesterday", then the date. */
export function clock(atMs: number, now: Date = new Date()): string {
  const at = new Date(atMs);
  if (Number.isNaN(at.getTime())) return "";
  const hours = at.getHours() % 12 || 12;
  const time = `${hours}:${String(at.getMinutes()).padStart(2, "0")} ${at.getHours() < 12 ? "AM" : "PM"}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(now);
  const yesterday = day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  if (day(at) === today) return time;
  if (day(at) === yesterday) return `Yesterday ${time}`;
  const date = `${MONTHS[at.getMonth()]} ${at.getDate()}`;
  return at.getFullYear() === now.getFullYear() ? `${date} · ${time}` : `${date}, ${at.getFullYear()} · ${time}`;
}

/** How long something took: `42s`, `3m 05s`, `1h 12m`. */
export function duration(ms: number): string {
  const secs = Math.floor(ms / 1000);
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
  return `${Math.floor(secs / 3600)}h ${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}m`;
}

// ── Hand-offs ───────────────────────────────────────────────────────────────

const ended = (t: Task) => !(t.status === "running" || t.status === "waiting" || t.status === "paused");
export const going = (t: Task) => t.status === "running" || t.status === "waiting";

/** A parent's hand-offs worth a card: those still going, and those handed off
 *  since the person last wrote. */
export function shownTasks(tasks: Task[], blocks: Block[]): Task[] {
  let since: number | null = null;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const m = userOf(blocks[i]);
    // One the person wrote with its time: an untimed one (restored from an old save) doesn't count.
    if (m && m.from === "Person" && m.at != null) {
      since = m.at;
      break;
    }
  }
  return tasks.filter((t) => !ended(t) || since === null || t.created_at >= since);
}

const ROLE: Record<Task["role"], string> = {
  implementation: "Implementation",
  research: "Research",
  review: "Review",
  design: "Design",
  test: "Test",
  general: "General",
};
export const roleName = (role: Task["role"]) => ROLE[role] ?? "General";

/** A hand-off's state as its card says it. */
export function taskStatus(task: Task, childWaiting: boolean): string {
  if (task.status === "running") return childWaiting ? "Needs you" : "Working";
  return task.status.charAt(0).toUpperCase() + task.status.slice(1);
}

// ── Finding ─────────────────────────────────────────────────────────────────

/** Where `needle` (lowercase) shows in `hay`, case aside, as [start, end) offsets. */
export function findAll(hay: string, needle: string): [number, number][] {
  if (!needle) return [];
  const lower = hay.toLowerCase();
  // Lowercasing that changes lengths (rare) would shift offsets: fall back to exact.
  const text = lower.length === hay.length ? lower : hay;
  const out: [number, number][] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) out.push([at, at + needle.length]);
  return out;
}

/** The text find looks through in a block not drawn yet: what it shows as selectable text, as written. */
export function searchable(block: Block | undefined): string | null {
  if (!block || typeof block !== "object") return null;
  if ("User" in block) return block.User.text;
  if ("Text" in block) return block.Text;
  if ("SignIn" in block) return block.SignIn.command;
  return null;
}
