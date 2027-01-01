// The transcript's blocks, one row each (transcript.rs): messages, thoughts,
// tool calls and the files they edited, subagents, permissions, notices and
// the rules between turns.
import { Delete as DeleteGlyph } from "lucide-react";
import { memo, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { fileSrc, Markdown } from "../markdown";
import { ipc, useSettings, type Block, type Message, type Permission, type Sender, type ThreadId, type ToolCall, type ToolKind } from "../ipc";
import { Icon, isMac, keys, Line, Spinner, Stat, Tooltip, useContextMenu, splitPath, type IconName, type MenuEntries } from "../ui";
import { AskCard } from "./ask";
import { relativePath, tilde, useChat } from "./context";
import { diffTarget, pathsAreFiles } from "./links";
import {
  activitySummary,
  clock,
  countLines,
  duration,
  outputImages,
  outputTail,
  subagentTitle,
  thoughtLines,
  tools,
  working,
  type Row,
} from "./model";
import { setPick, toggle, useOpen, usePick } from "./ui-state";

/** How wide a diff row's path may grow: the column less what's around it. */
const PATH_MAX = 760 - 240;

/** A quiet line of metadata under a message or turn. */
export const Meta = ({ children, className = "" }: { children: ReactNode; className?: string }) => <div className={`chat-meta ${className}`}>{children}</div>;

/** What a transcript row needs to know beyond its blocks. */
export interface RowProps {
  row: Row;
  blocks: Block[];
  /** The thread answers go to; null in a view that can't answer (a subagent's). */
  thread: ThreadId | null;
  /** What open tool calls and the like are kept under. */
  scope: string;
  /** The thread is at work: the last text still streams. */
  live: boolean;
}

/** One row of a transcript, as `rowPlan` laid it out. */
export const TranscriptRow = memo(
  function TranscriptRow({ row, blocks, thread, scope, live }: RowProps) {
    if (row.kind === "summary") return <SummaryLine scope={scope} start={row.start} line={activitySummary(blocks.slice(row.start, row.end))} />;
    const i = row.index;
    return <BlockView block={blocks[i]} index={i} thread={thread} scope={scope} streaming={live && i === blocks.length - 1} />;
  },
  (a, b) => {
    if (a.thread !== b.thread || a.scope !== b.scope || a.row.kind !== b.row.kind) return false;
    if (a.row.kind === "summary" && b.row.kind === "summary") {
      if (a.row.start !== b.row.start || a.row.end !== b.row.end) return false;
      for (let i = a.row.start; i < a.row.end; i++) if (a.blocks[i] !== b.blocks[i]) return false;
      return true;
    }
    const i = (a.row as { index: number }).index;
    if (i !== (b.row as { index: number }).index || a.blocks[i] !== b.blocks[i]) return false;
    // Streaming ends when the block stops being the live last one.
    const streams = (p: RowProps) => p.live && i === p.blocks.length - 1;
    return streams(a) === streams(b);
  },
);

interface BlockProps {
  block: Block;
  index: number;
  thread: ThreadId | null;
  scope: string;
  streaming: boolean;
}

function BlockView({ block, index, thread, scope, streaming }: BlockProps) {
  const chat = useChat();
  const now = new Date();
  if (typeof block !== "object") return null;
  if ("User" in block) return <UserBlock message={block.User} />;
  if ("Text" in block)
    return (
      <div className="chat-text">
        <Markdown
          text={block.Text.trim()}
          streaming={streaming}
          onLink={chat.onLink}
          threadTitle={chat.actions.threadTitle}
          canvas={chat.actions.canvas}
        />
      </div>
    );
  if ("Thought" in block) return <ThoughtBlock scope={scope} index={index} text={block.Thought} />;
  if ("Tool" in block) return <ToolBlock tool={block.Tool} scope={scope} index={index} thread={thread} />;
  if ("Permission" in block) return <PermissionCard permission={block.Permission} thread={thread} />;
  if ("Ask" in block) return <AskCard ask={block.Ask} thread={thread} />;
  if ("Notice" in block)
    return (
      <div className="chat-notice">
        <span className="chat-notice-icon">
          <Icon name="info" size={13} />
        </span>
        <div className="chat-notice-text">{block.Notice}</div>
      </div>
    );
  if ("SignIn" in block) return <SignIn agent={block.SignIn.agent} command={block.SignIn.command} />;
  if ("TurnEnded" in block)
    return (
      <div className="chat-turn-ended">
        <Meta>{`Worked for ${duration(block.TurnEnded.worked_ms)} · ${clock(block.TurnEnded.at, now)}`}</Meta>
      </div>
    );
  if ("Handoff" in block)
    return (
      <div className="chat-handoff">
        <div className="chat-rule" />
        <Meta>{`Handed off from ${block.Handoff.from} to ${block.Handoff.to} · ${clock(block.Handoff.at, now)}`}</Meta>
        <div className="chat-rule" />
      </div>
    );
  return null;
}

// ── Messages ────────────────────────────────────────────────────────────────

/** What was sent, as Markdown with its chips, as it looked when typed. */
function UserBlock({ message }: { message: Message }) {
  const chat = useChat();
  return (
    <div className="chat-user">
      <SenderRow from={message.from} />
      <div className="chat-bubble">
        <Markdown text={message.text} hardBreaks onLink={chat.onLink} threadTitle={chat.actions.threadTitle} canvas={chat.actions.canvas} />
      </div>
      {message.at !== null && <Meta className="chat-user-time">{clock(message.at)}</Meta>}
    </div>
  );
}

/** Who sent a message the person didn't: another thread, with a way back to it, or Chat itself. */
export function SenderRow({ from, className = "" }: { from: Sender; className?: string }) {
  const chat = useChat();
  if (from === "Person") return null;
  if (from === "Chat") return <div className={`chat-from ${className}`}>From Chat: your hand-offs' results</div>;
  const { id, title } = from.Thread;
  return (
    <div className={`chat-from ${className}`} data-testid="from-thread">
      <span className="chat-from-title">{`From thread \u201c${title}\u201d`}</span>
      <button type="button" className="chat-from-open" data-testid="open-sender" onClick={() => chat.actions.openThread?.(id)}>
        Open thread
      </button>
    </div>
  );
}

function SignIn({ agent, command }: { agent: string; command: string | null }) {
  const steps = command
    ? `Run this in a terminal (${keys("ctrl-`")}), finish signing in in your browser, then try again.`
    : "Sign in with its own command-line tool, then try again.";
  return (
    <div className="chat-notice">
      <span className="chat-notice-icon">
        <Icon name="info" size={13} />
      </span>
      <div className="chat-signin">
        <div className="chat-notice-text">{`${agent} isn't signed in. ${steps}`}</div>
        {command && <Markdown text={"```sh\n" + command + "\n```"} />}
      </div>
    </div>
  );
}

// ── Thinking ────────────────────────────────────────────────────────────────

/** Thought progress stays one row tall: a short marker per update, hovering
 *  one shows its line. Opened, every line hangs off a curled rule. */
function ThoughtBlock({ scope, index, text }: { scope: string; index: number; text: string }) {
  const lines = thoughtLines(text);
  const key = `thought:${scope}:${index}`;
  const picked = usePick(key);
  const selected = Math.min(picked ?? lines.length - 1, lines.length - 1);
  const open = useOpen(key);
  return (
    <div className="chat-thought">
      <div className="chat-thought-line" data-open={open || undefined} onClick={() => toggle(key)}>
        <span className="chat-thought-markers">
          {lines.map((_, i) => (
            <span key={i} className="chat-thought-marker" data-on={i === selected || undefined} onMouseMove={() => setPick(key, i)}>
              <span />
            </span>
          ))}
        </span>
        <span className="chat-one-line">{open ? "Thought" : lines[selected]}</span>
        <span className="chat-chevron">
          <Icon name={open ? "chevron-down" : "chevron-right"} size={12} />
        </span>
      </div>
      {open && (
        <div className="chat-thought-body">
          {lines.map((line, i) => (
            <div key={i} className="chat-thought-item" data-first={i === 0 || undefined} data-last={i === lines.length - 1 || undefined}>
              <span className="chat-thought-rule" />
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A run of thinking and tool calls folded into one line; clicking it shows them in place. */
function SummaryLine({ scope, start, line }: { scope: string; start: number; line: string }) {
  const key = `summary:${scope}:${start}`;
  const open = useOpen(key);
  return (
    <div>
      <div className="chat-summary" onClick={() => toggle(key)}>
        <span className="chat-summary-text">{line}</span>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={12} />
      </div>
    </div>
  );
}

// ── Tool calls ──────────────────────────────────────────────────────────────

const VERBS: Record<ToolKind, [IconName | "delete", string]> = {
  Think: ["brain", "Thought"],
  Read: ["file-text", "Read"],
  Search: ["search", "Searched"],
  Execute: ["terminal", "Ran"],
  Edit: ["pencil", "Edited"],
  Delete: ["delete", "Deleted"],
  Move: ["file-text", "Moved"],
  Fetch: ["globe", "Fetched"],
  Other: ["plug", "Used"],
};

function Glyph({ name, size = 13 }: { name: IconName | "delete"; size?: number }) {
  return name === "delete" ? <DeleteGlyph className="icon" size={size} aria-hidden /> : <Icon name={name} size={size} />;
}

/** How a call went: a spinner while it runs, a red mark when it failed, its glyph otherwise. */
function ToolMark({ tool, glyph }: { tool: ToolCall; glyph: IconName | "delete" }) {
  if (tool.status === "Running") return <Spinner />;
  if (tool.status === "Failed")
    return (
      <span className="chat-mark" style={{ color: "var(--red)" }}>
        <Icon name="circle-x" size={13} />
      </span>
    );
  const color = tool.status === "Done" && tool.kind === "Edit" ? "var(--amber)" : "var(--quiet)";
  return (
    <span className="chat-mark" style={{ color }}>
      <Glyph name={glyph} />
    </span>
  );
}

/** A subagent's state: a spinner while it works, a mark once done. */
export function SubagentMark({ status }: { status: ToolCall["status"] }) {
  if (status === "Running") return <Spinner />;
  const [name, color]: [IconName, string] =
    status === "Failed" ? ["circle-x", "var(--red)"] : status === "Done" ? ["subagent", "var(--blue)"] : ["subagent", "var(--quiet)"];
  return (
    <span className="chat-mark" style={{ color }}>
      <Icon name={name} size={13} />
    </span>
  );
}

const known = new Map<string, boolean>();

/** Which of `paths` are files, asked of the backend once each. */
function useFiles(paths: string[]): (path: string) => boolean {
  const [, redraw] = useState(0);
  const missing = paths.filter((p) => !known.has(p));
  const wanted = missing.join("\n");
  useEffect(() => {
    if (!wanted) return;
    const asked = wanted.split("\n");
    let live = true;
    pathsAreFiles(asked)
      .then((found) => {
        asked.forEach((p, i) => known.set(p, !!found[i]));
        if (live) redraw((n) => n + 1);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wanted]);
  return (p) => known.get(p) === true;
}

/** One line per tool call: what ran, on what, and how it went. A call that
 *  edited files gets a line per file instead, each opening its diff. */
function ToolBlock({ tool, scope, index, thread }: { tool: ToolCall; scope: string; index: number; thread: ThreadId | null }) {
  if (tool.subagent) return <SubagentLine tool={tool} thread={thread} />;
  if (tool.diffs.length) return <DiffRows tool={tool} thread={thread} />;
  return <ToolLine tool={tool} scope={scope} index={index} />;
}

function ToolLine({ tool, scope, index }: { tool: ToolCall; scope: string; index: number }) {
  const chat = useChat();
  const tabWidth = useSettings()?.tab_width ?? 4;
  const [glyph, verb] = VERBS[tool.kind] ?? VERBS.Other;
  const candidates = useMemo(() => {
    const out: string[] = [];
    for (const line of tool.output.split("\n")) {
      const m = /^!\[[^\]]*\]\(<?(?:file:\/\/)?(\/[^>)]*)>?\)$/.exec(line.trim());
      if (m) out.push(decodeIfUrl(line, m[1]));
    }
    return out;
  }, [tool.output]);
  const isFile = useFiles(candidates);
  const { text, pictures } = outputImages(tool.output, isFile);
  const output = text.trimEnd();
  const last = output.split("\n").pop()?.trim() ?? "";
  const detail = last || (pictures.length === 1 ? "1 image" : pictures.length > 1 ? `${pictures.length} images` : "");
  const key = `tool:${scope}:${index}`;
  const open = useOpen(key);
  // Thoughts are prose; everything else names a command, file or query.
  const prose = tool.kind === "Think";
  const line = (
    <div className="chat-tool" data-open={open || undefined} onClick={() => toggle(key)}>
      <ToolMark tool={tool} glyph={glyph} />
      <span className="chat-tool-verb">{verb}</span>
      <Line text={tool.title} detail={detail || undefined} detailColor="var(--quiet)" className={`chat-tool-title ${prose ? "" : "mono chat-mono"}`} />
      <span className="chat-chevron">
        <Icon name={open ? "chevron-down" : "chevron-right"} size={12} />
      </span>
    </div>
  );
  if (!open) return <div>{line}</div>;
  const { lines, hidden } = outputTail(output, tabWidth);
  return (
    <div>
      {line}
      <div className="chat-tool-open">
        <div className={`chat-tool-full selectable ${prose ? "" : "mono chat-mono"}`}>{tool.title}</div>
        {lines.length > 0 && (
          <div className="chat-tool-output mono chat-mono selectable">
            {hidden > 0 && <div className="chat-tool-earlier">{`… ${hidden} earlier lines`}</div>}
            {lines.map((l, i) => (
              <div key={i} className="chat-tool-output-line">
                {l}
              </div>
            ))}
          </div>
        )}
        {pictures.length > 0 && (
          <div className="chat-tool-pictures">
            {pictures.map((path) => (
              <Tooltip key={path} content={tilde(path)}>
                <div className="chat-tool-picture" onClick={() => chat.actions.openFile?.(path)}>
                  <img src={fileSrc(path)} alt="" />
                </div>
              </Tooltip>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function decodeIfUrl(line: string, path: string) {
  return line.includes("file://") ? decodeURIComponent(path) : path;
}

/** A file path as a mono name and a quiet folder, relative to the project. */
function PathLabel({ path, max }: { path: string; max: number }) {
  const chat = useChat();
  const [name, dir] = splitPath(relativePath(chat.project, path));
  return <Line text={name} detail={dir || undefined} detailColor="var(--quiet)" className="chat-path mono chat-mono" style={{ maxWidth: max }} />;
}

/** What's known of the paths diff rows name (a file? in a repository?), asked again as the pointer comes to a row. */
const targets = new Map<string, { file: boolean; repo: boolean }>();
const askTarget = (path: string) =>
  void diffTarget(path)
    .then(([file, repo]) => targets.set(path, { file, repo }))
    .catch(() => {});

function DiffRows({ tool, thread }: { tool: ToolCall; thread: ThreadId | null }) {
  const chat = useChat();
  const menu = useContextMenu((event: MouseEvent) => {
    const path = (event.currentTarget as HTMLElement).dataset.path!;
    const about = targets.get(path) ?? { file: true, repo: false };
    const fromApp = thread !== null && chat.actions.diffMenu?.(thread, path, about);
    if (fromApp) return fromApp;
    const entries: MenuEntries = [
      { label: "View file", icon: "file-code", disabled: !about.file, onSelect: () => chat.actions.openFile?.(path) },
      { label: isMac ? "Reveal in Finder" : "Show in file manager", icon: "folder-open", onSelect: () => void ipc.revealPath(path).catch(() => {}) },
    ];
    return entries;
  });
  return (
    <div>
      {tool.diffs.map((diff, i) => {
        const [adds, dels] = countLines(diff.old ?? "", diff.new);
        const said = tool.status === "Pending" ? "Wants to edit" : tool.status === "Failed" ? "Didn't edit" : diff.old === null ? "Created" : "Edited";
        return (
          <div
            key={i}
            className="chat-edit"
            data-path={diff.path}
            onPointerEnter={() => askTarget(diff.path)}
            onContextMenu={menu.onContextMenu}
            onClick={() => thread !== null && chat.actions.openDiff?.(thread, diff.path)}
          >
            <ToolMark tool={tool} glyph="pencil" />
            <span className="chat-edit-verb">{said}</span>
            <PathLabel path={diff.path} max={PATH_MAX} />
            <Stat adds={adds} dels={dels} />
          </div>
        );
      })}
      {menu.menu}
    </div>
  );
}

/** A subagent: its task and how far it got, opening its own transcript in a tab. */
function SubagentLine({ tool, thread }: { tool: ToolCall; thread: ThreadId | null }) {
  const chat = useChat();
  const sub = tool.subagent!;
  const steps = tools(sub.blocks).length;
  const detail = steps === 0 ? undefined : steps === 1 ? "1 step" : `${steps} steps`;
  return (
    <div>
      <div className="chat-tool chat-subagent" onClick={() => thread !== null && chat.actions.openSubagent?.(thread, tool.id)}>
        <SubagentMark status={working(tool) ? "Running" : tool.status} />
        <span className="chat-tool-verb">{sub.kind ?? "Subagent"}</span>
        <Line text={subagentTitle(tool)} detail={detail} detailColor="var(--quiet)" className="chat-tool-title" />
        <span className="chat-chevron">
          <Icon name="external-link" size={12} />
        </span>
      </div>
    </div>
  );
}

// ── Permission ──────────────────────────────────────────────────────────────

/** The agent asking before it acts: the question and one button per answer. */
function PermissionCard({ permission, thread }: { permission: Permission; thread: ThreadId | null }) {
  const waiting = permission.chosen === null;
  return (
    <div className="card chat-card chat-permission" data-waiting={waiting || undefined}>
      <div className="chat-permission-row">
        <span style={{ color: waiting ? "var(--blue)" : "var(--quiet)", display: "inline-flex" }}>
          <Icon name="shield-check" />
        </span>
        <div className="chat-permission-title">{permission.title}</div>
        {waiting ? (
          <div className="chat-actions">
            {permission.answers.map((answer, i) => (
              <button
                key={answer.id}
                type="button"
                className="chat-button"
                data-primary={(answer.allow && i === 0) || undefined}
                data-testid={answer.allow && i === 0 ? "permission-allow" : undefined}
                onClick={() => thread !== null && void ipc.answerPermission(thread, permission.id, answer.id).catch(() => {})}
              >
                {answer.name}
              </button>
            ))}
          </div>
        ) : (
          <span className="chat-label chat-settled">{permission.chosen}</span>
        )}
      </div>
    </div>
  );
}
