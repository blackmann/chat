// What follows a thread's blocks (chat.rs's `transcript_footer` and
// child_tab.rs's cards): the hand-offs it started, messages waiting their
// turn, that the agent is working, what went wrong and the ways on, and what
// the turn changed. And above the composer, what running hand-offs wait on.
import { useEffect, useState, type MouseEvent } from "react";
import { Markdown } from "../markdown";
import { ipc, isBusy, useThread, type Block, type Permission, type Row, type Task, type ThreadId, type ThreadView } from "../ipc";
import { Icon, isMac, Spinner, Stat, Tooltip } from "../ui";
import { SenderRow } from "./blocks";
import { useChat } from "./context";
import { going, roleName, shownTasks, taskStatus } from "./model";

// ── Child threads by their saved ids ────────────────────────────────────────

const places = new Map<Row, ThreadId | null>();
const waiters = new Map<Row, Promise<ThreadId | null>>();

/** Whether the backend said no thread is saved as `row` (it was deleted). */
export const placeGone = (row: Row) => places.has(row) && places.get(row) === null;

/** The in-memory id of the thread saved as `row`, once the backend says. */
export function usePlace(row: Row | null): ThreadId | null {
  const [, redraw] = useState(0);
  const known = row === null ? null : places.get(row);
  useEffect(() => {
    if (row === null || places.has(row)) return;
    let live = true;
    let wait = waiters.get(row);
    if (!wait) {
      wait = ipc
        .threadPlace(row)
        .then((p) => p?.thread ?? null)
        .catch(() => null);
      waiters.set(row, wait);
    }
    wait.then((id) => {
      places.set(row, id);
      waiters.delete(row);
      if (live) redraw((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [row]);
  return known ?? null;
}

const pendingPermission = (blocks: Block[]): Permission | null => {
  for (const b of blocks) if (typeof b === "object" && "Permission" in b && b.Permission.chosen === null) return b.Permission;
  return null;
};

// ── After the blocks ────────────────────────────────────────────────────────

export function Footer({ view }: { view: ThreadView }) {
  const chat = useChat();
  const meta = view.meta;
  const tasks = meta.row === null ? [] : shownTasks(meta.tasks, view.blocks);
  const changes = meta.changes;
  const [adds, dels] = changes.reduce(([a, d], c) => [a + c.adds, d + c.dels], [0, 0]);
  return (
    <div className="chat-footer">
      {tasks.map((task) => (
        <ChildCard key={task.id} task={task} />
      ))}
      {meta.queued.map((queued, n) => (
        <div key={n} className="chat-queued">
          <div className="chat-queued-head">
            <span className="chat-queued-label">Queued</span>
            <SenderRow from={queued.from} className="chat-from-inline" />
          </div>
          <Markdown text={queued.shown} hardBreaks onLink={chat.onLink} threadTitle={chat.actions.threadTitle} canvas={chat.actions.canvas} />
        </div>
      ))}
      {meta.state === "Running" && (
        <div className="chat-working">
          <Spinner />
          <span>{meta.ready ? "Working…" : "Starting the agent…"}</span>
          <span style={{ color: "var(--quiet)" }}>esc to interrupt</span>
        </div>
      )}
      {meta.problem && (
        <div className="chat-problem">
          <span className="chat-notice-icon" style={{ color: "var(--red)" }}>
            <Icon name="triangle-alert" size={13} />
          </span>
          <div className="chat-notice-text">{meta.problem}</div>
        </div>
      )}
      {meta.retries.length > 0 && (
        <div className="chat-retries">
          {meta.retries.map((how) => {
            const [glyph, name, tip] =
              how === "continue" ? (["play", "Continue", "Pick up where the agent left off"] as const) : (["rotate-ccw", "Try again", "Send your last message again"] as const);
            return (
              <Tooltip key={how} content={tip}>
                <button type="button" className="chat-button chat-retry" data-testid={`retry-${how}`} onClick={() => void ipc.retryTurn(meta.id, how).catch(() => {})}>
                  <Icon name={glyph} size={12} />
                  {name}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}
      {meta.state === "Done" && changes.length > 0 && (
        <div className="card chat-card chat-changes">
          <div className="chat-changes-row">
            <span style={{ color: "var(--amber)", display: "inline-flex" }}>
              <Icon name="file-diff" />
            </span>
            <span style={{ fontWeight: "var(--ui-medium)" }}>{`${changes.length} file${changes.length === 1 ? "" : "s"} changed`}</span>
            <Stat adds={adds} dels={dels} />
            <span style={{ flex: 1 }} />
            <button type="button" className="chat-button" onClick={() => chat.actions.reviewChanges?.(meta.id)}>
              Review changes
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A hand-off this thread started: opens beside the chat, ⌘-click shows it here. */
function ChildCard({ task }: { task: Task }) {
  const chat = useChat();
  const id = usePlace(task.child);
  const child = useThread(id);
  // Only a thread that's there gets a card (a deleted child has none, as the old list left it out).
  if (id === null || !child) return null;
  const status = taskStatus(task, child.meta.state === "Waiting");
  const onClick = (e: MouseEvent) => {
    if (isMac ? e.metaKey : e.ctrlKey) chat.actions.openThread?.(task.child);
    else chat.actions.openChild?.(task.child);
  };
  return (
    <div className="card chat-card chat-child">
      <Tooltip content="Open beside the chat · ⌘-click to show it here">
        <div className="chat-child-row" data-testid="child-card" onClick={onClick}>
          {going(task) ? (
            <Spinner />
          ) : (
            <span className="chat-mark" style={{ color: "var(--blue)" }}>
              <Icon name="subagent" size={13} />
            </span>
          )}
          <span style={{ flexShrink: 0, color: "var(--muted)" }}>{`${roleName(task.role)} hand-off`}</span>
          <span className="chat-ellipsis">{child.meta.title}</span>
          <span className="chat-child-status">{status}</span>
        </div>
      </Tooltip>
    </div>
  );
}

// ── Above the composer ──────────────────────────────────────────────────────

/** What the parent's running hand-offs wait on the person for: a permission,
 *  answered here, or a question, which opens the child. */
export function ChildRequests({ view }: { view: ThreadView }) {
  const tasks = view.meta.row === null ? [] : view.meta.tasks.filter(going);
  if (!tasks.length) return null;
  return (
    <div className="chat-requests">
      {tasks.map((task) => (
        <ChildRequest key={task.id} task={task} />
      ))}
    </div>
  );
}

function ChildRequest({ task }: { task: Task }) {
  const chat = useChat();
  const id = usePlace(task.child);
  const child = useThread(id);
  if (!child || id === null || child.meta.state !== "Waiting") return null;
  const permission = pendingPermission(child.blocks);
  if (permission) {
    let firstAllow = true;
    return (
      <div className="chat-request" data-testid="child-approval">
        <span className="chat-ellipsis">{`\u201c${child.meta.title}\u201d asks: ${permission.title}`}</span>
        <span className="chat-request-actions">
          {permission.answers.map((answer) => {
            const testid = answer.allow && firstAllow ? "child-allow" : "child-answer";
            if (answer.allow) firstAllow = false;
            return (
              <button key={answer.id} type="button" className="chat-request-button" data-testid={testid} onClick={() => void ipc.answerPermission(id, permission.id, answer.id).catch(() => {})}>
                {answer.name}
              </button>
            );
          })}
        </span>
      </div>
    );
  }
  return (
    <div className="chat-request">
      <span className="chat-ellipsis">{`\u201c${child.meta.title}\u201d has a question for you`}</span>
      <button type="button" className="chat-request-button" data-testid="open-child" onClick={() => chat.actions.openChild?.(task.child)}>
        Open
      </button>
    </div>
  );
}

export const busy = (view: ThreadView | null) => !!view && isBusy(view.meta.state);
