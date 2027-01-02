// Transcripts in tabs beside the chat: a subagent's (transcript.rs's
// `subagent_view`: what it was asked, what it did, what it returned), and a
// hand-off's child thread (child_tab.rs's `thread_pane`: its title and state,
// its transcript, and a composer that writes to it).
import { Suspense, useMemo, useRef } from "react";
import { Markdown } from "../markdown";
import { useProjects, useSettings, useThread, type Row as SavedRow, type ThreadId } from "../ipc";
import { EmptyState, ScrollArea, Spinner } from "../ui";
import { Meta, SubagentMark, TranscriptRow } from "./blocks";
import { LazyComposer, useLinkHandler } from "./chat-view";
import { Ctx, type ChatActions, type ChatContext } from "./context";
import { placeGone, usePlace } from "./footer";
import { findSubagent, rowPlan, rowKey, subagentTitle, working, type Row } from "./model";
import { Transcript, type TranscriptHandle } from "./transcript";
import { isOpen, useUiVersion } from "./ui-state";
import "./chat.css";

const STATUS: Record<string, string> = { Running: "running", Waiting: "needs person", Done: "finished", Idle: "idle", Failed: "failed" };

/** A subagent's own transcript, in its tab. */
export function SubagentView({ threadId, toolId, actions = {} }: { threadId: ThreadId; toolId: string; actions?: ChatActions }) {
  const view = useThread(threadId);
  const settings = useSettings();
  const projects = useProjects();
  const onLink = useLinkHandler(threadId, view?.meta.project ?? null, actions);
  const project = projects.find((p) => p.id === view?.meta.project) ?? null;
  const ctx = useMemo<ChatContext>(() => ({ thread: threadId, project, actions, onLink }), [threadId, project, actions, onLink]);
  useUiVersion();
  const tool = view ? findSubagent(view.blocks, toolId) : null;
  if (!view) return <div className="chat" />;
  if (!tool?.subagent) return <EmptyState icon="subagent" title="Subagent not found" detail="It belongs to another thread, or that thread is gone." />;
  const sub = tool.subagent;
  const running = working(tool);
  const scope = `sub:${threadId}:${toolId}`;
  const status = running ? "Working" : tool.status === "Failed" ? "Failed" : "Done";
  const rows = rowPlan(sub.blocks, running, settings?.activity ?? "summary", (s) => isOpen(`summary:${scope}:${s}`));
  const result = tool.output.trim();
  return (
    <Ctx.Provider value={ctx}>
      <ScrollArea fade="page" page="var(--background)" className="chat-pane">
        <div className="chat-pane-list">
          <div className="chat-pane-head">
            <SubagentMark status={running ? "Running" : tool.status} />
            <div className="chat-pane-title">{subagentTitle(tool)}</div>
            <Meta>{sub.kind ? `${sub.kind} · ${status}` : status}</Meta>
          </div>
          {sub.prompt?.trim() && (
            <div className="chat-pane-prompt">
              <Markdown text={sub.prompt.trim()} hardBreaks onLink={onLink} threadTitle={actions.threadTitle} canvas={actions.canvas} />
            </div>
          )}
          {rows.map((row) => (
            <TranscriptRow key={rowKey(row)} row={row} blocks={sub.blocks} thread={null} scope={scope} live={running} />
          ))}
          {running ? (
            <div className="chat-working">
              <Spinner />
              <span>Working…</span>
            </div>
          ) : (
            sub.blocks.length === 0 && <Meta>It left nothing to show.</Meta>
          )}
          {!running && result && (
            <>
              <div className="chat-pane-returned">
                <Meta>Returned</Meta>
              </div>
              <div className="chat-text">
                <Markdown text={result} hardBreaks onLink={onLink} threadTitle={actions.threadTitle} canvas={actions.canvas} />
              </div>
            </>
          )}
        </div>
      </ScrollArea>
    </Ctx.Provider>
  );
}

/** A thread (a hand-off's child) in a tab beside the chat, by its saved id. */
export function ThreadPane({ row, actions = {} }: { row: SavedRow; actions?: ChatActions }) {
  const id = usePlace(row);
  const view = useThread(id);
  const settings = useSettings();
  const projects = useProjects();
  const onLink = useLinkHandler(id, view?.meta.project ?? null, actions);
  const project = projects.find((p) => p.id === view?.meta.project) ?? null;
  const ctx = useMemo<ChatContext | null>(() => (id === null ? null : { thread: id, project, actions, onLink }), [id, project, actions, onLink]);
  const uiVersion = useUiVersion();
  const handle = useRef<TranscriptHandle>(null);
  const meta = view?.meta;
  const live = !!meta && (meta.state === "Running" || meta.state === "Waiting");
  const scope = `child:${id}`;
  const rows = useMemo<Row[]>(
    () => (view ? rowPlan(view.blocks, live, settings?.activity ?? "summary", (s) => isOpen(`summary:${scope}:${s}`)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view?.blocks, live, settings?.activity, uiVersion, scope],
  );
  if (id === null && placeGone(row)) return <EmptyState icon="subagent" title="Thread not found" detail="It was deleted." />;
  if (id === null || !view || !ctx || !meta) return <div className="chat" />;
  const agent = settings?.agents[meta.agent]?.name ?? meta.agent_name;
  const header = (
    <div className="chat-pane-head chat-pane-head-thread">
      <div className="chat-pane-title">{meta.title}</div>
      <div className="chat-pane-state">{`${agent} · ${STATUS[meta.state] ?? meta.state}`}</div>
    </div>
  );
  return (
    <Ctx.Provider value={ctx}>
      <div className="chat chat-thread-pane" data-testid="child-pane">
        <div className="chat-main">
          <Transcript
            // Made anew per thread, so each opens where it was left.
            key={scope}
            scope={scope}
            rows={rows}
            renderRow={(r, i) => (
              <>
                {i === 0 && header}
                <TranscriptRow row={r} blocks={view.blocks} thread={id} scope={String(id)} live={live} />
              </>
            )}
            footer={
              <>
                {rows.length === 0 && header}
                {meta.state === "Running" && (
                  <div className="chat-working">
                    <Spinner />
                    <span>Working…</span>
                  </div>
                )}
              </>
            }
            handle={handle}
          />
        </div>
        <div className="chat-child-composer" data-testid="child-composer">
          {LazyComposer && (
            <Suspense fallback={null}>
              <LazyComposer threadId={id} projectId={meta.project} variant="child" placeholder="Message this thread" onSend={() => handle.current?.follow()} />
            </Suspense>
          )}
        </div>
      </div>
    </Ctx.Provider>
  );
}
