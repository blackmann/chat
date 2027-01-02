// The chat tab (chat.rs): the thread's transcript above its composer in one
// readable column, with the empty thread's games, the thread's find bar,
// comments on its text, and the requests its hand-offs wait on.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type MouseEvent } from "react";
import { Games } from "../games";
import { openExternal, type LinkTarget } from "../markdown";
import { ipc, useProjects, useSettings, useThread, type ProjectId, type ThreadId, type ThreadView } from "../ipc";
import { EmptyState, isMac, keys } from "../ui";
import { primeAsks, unprimeAsks } from "./ask";
import { sentRows } from "./scrubber";
import { TranscriptRow } from "./blocks";
import { useComments } from "./comments";
import { Ctx, type ChatActions, type ChatContext } from "./context";
import { aim, closedFind, currentIndex, FindBar, firstInView, hasReveal, hits, onReveal, resolveFind, resolveReveal, step, type FindState } from "./find";
import { ChildRequests, Footer } from "./footer";
import { linkAction, needsFile, resolveLink } from "./links";
import { rowPlan, type Row } from "./model";
import { Transcript, type TranscriptHandle } from "./transcript";
import { isOpen, useUiVersion } from "./ui-state";
import "./chat.css";

export interface ChatViewProps {
  /** The thread to show; null shows how to pick one. */
  threadId: ThreadId | null;
  /** Its tab is the one showing: ⌘F, ⌘G, ⇧⌘G and ⌘L are its own. Default true. */
  active?: boolean;
  actions?: ChatActions;
  /** Escape stops a busy agent here too (the shell's keys do it in the app). */
  escInterrupts?: boolean;
}

interface ComposerProps {
  threadId: ThreadId;
  projectId: ProjectId;
  variant?: "main" | "child";
  placeholder?: string;
  onSend?: () => void;
}

// The composer, when it's there; built apart, so it's looked for rather than imported.
const composerModule = Object.values(import.meta.glob<{ Composer: ComponentType<ComposerProps> }>("../composer/index.ts"))[0];
export const LazyComposer = composerModule ? lazy(() => composerModule().then((m) => ({ default: m.Composer }))) : null;

/** The thread's link handler: web to the browser, app links in the app, paths to files. */
export function useLinkHandler(thread: ThreadId | null, project: ProjectId | null, actions: ChatActions) {
  const latest = useRef(actions);
  latest.current = actions;
  return useCallback(
    (href: string, event: MouseEvent, target: LinkTarget) => {
      event.preventDefault();
      const secondary = isMac ? event.metaKey : event.ctrlKey;
      const go = (file: Awaited<ReturnType<typeof resolveLink>>) => {
        const action = linkAction(href, target, file, secondary);
        const a = latest.current;
        switch (action.kind) {
          case "external":
            return openExternal(action.url);
          case "thread":
            return a.openThread?.(action.row);
          case "canvas":
            return a.openCanvas?.(action.folder);
          case "open":
            return a.openFile?.(action.path, action.lines);
          case "reveal":
            return void ipc.revealPath(action.path).catch(() => {});
        }
      };
      if (needsFile(target)) resolveLink(thread, project, href).then(go, () => go(null));
      else go(null);
    },
    [thread, project],
  );
}

/** The find bar as the last thread left it, for the next one this window shows. */
let carriedFind = { open: false, query: "" };

/** Find in the thread, asked for from outside the chat (⌘ F on another tab, the launcher). */
type FindAsk = "open" | "next" | "previous";
const finders = new Map<ThreadId, (ask: FindAsk, fresh: boolean) => boolean>();
/** Open the thread's find bar (`fresh`: the chat tab just came forward, so closing goes to the composer), or step it; false when nothing did. */
export function threadFind(thread: ThreadId, ask: FindAsk, fresh = false): boolean {
  return finders.get(thread)?.(ask, fresh) ?? false;
}

export function ChatView({ threadId, active = true, actions = {}, escInterrupts = false }: ChatViewProps) {
  const view = useThread(threadId);
  if (threadId === null)
    return (
      <div className="chat">
        <EmptyState icon="message" title="No thread selected" detail={`Pick a thread on the left, or start a new one with ${keys("secondary-n")}.`} />
      </div>
    );
  if (!view) return <div className="chat" />;
  return <ThreadChat key={threadId} thread={threadId} view={view} active={active} actions={actions} escInterrupts={escInterrupts} />;
}

function ThreadChat({ thread, view, active, actions, escInterrupts }: { thread: ThreadId; view: ThreadView; active: boolean; actions: ChatActions; escInterrupts: boolean }) {
  const meta = view.meta;
  // Questions waiting as the thread comes up (once its blocks are in) leave the keys where they are.
  const primed = useRef(false);
  if (!primed.current && !meta.unloaded) {
    primed.current = true;
    primeAsks(thread, view.blocks);
  }
  useEffect(() => () => unprimeAsks(thread), [thread]);
  const settings = useSettings();
  const projects = useProjects();
  const project = projects.find((p) => p.id === meta.project) ?? null;
  const onLink = useLinkHandler(thread, meta.project, actions);
  const latestActions = useRef(actions);
  latestActions.current = actions;
  // Stable, so rows (memoised) aren't drawn again when the app re-renders.
  const stableActions = useMemo<ChatActions>(
    () => ({
      openFile: (...a) => latestActions.current.openFile?.(...a),
      openDiff: (...a) => latestActions.current.openDiff?.(...a),
      diffMenu: actions.diffMenu ? (...a) => latestActions.current.diffMenu?.(...a) ?? [] : undefined,
      openSubagent: (...a) => latestActions.current.openSubagent?.(...a),
      openThread: (...a) => latestActions.current.openThread?.(...a),
      openChild: (...a) => latestActions.current.openChild?.(...a),
      openCanvas: (...a) => latestActions.current.openCanvas?.(...a),
      reviewChanges: (...a) => latestActions.current.reviewChanges?.(...a),
      threadTitle: actions.threadTitle,
      canvas: actions.canvas,
    }),
    // A new lookup is a new answer: rows draw their links again.
    [actions.threadTitle, actions.canvas, !actions.diffMenu],
  );
  const ctx = useMemo<ChatContext>(() => ({ thread, project, actions: stableActions, onLink }), [thread, project, stableActions, onLink]);

  const live = meta.state === "Running" || meta.state === "Waiting";
  const uiVersion = useUiVersion();
  const scope = String(thread);
  const rows = useMemo<Row[]>(
    () => rowPlan(view.blocks, live, settings?.activity ?? "summary", (start) => isOpen(`summary:${scope}:${start}`)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.blocks, live, settings?.activity, uiVersion, scope],
  );

  const scrubs = settings?.scrubber !== false;
  const sent = useMemo(() => (scrubs ? sentRows(rows, view.blocks) : undefined), [scrubs, rows, view.blocks]);

  const handle = useRef<TranscriptHandle>(null);
  const root = useRef<HTMLElement | null>(null);
  const flags = useRef<HTMLDivElement>(null);
  const comments = useComments({ thread, root, layer: flags, blocks: view.blocks, queued: meta.queued });

  // ── Find ──
  const [find, setFind] = useState<FindState>(() => ({ ...closedFind(), ...carriedFind }));
  // The bar and its query are the window's, not the thread's: they stay as another thread shows (find.rs).
  useEffect(() => {
    carriedFind = { open: find.open, query: find.query };
  }, [find.open, find.query]);
  const findRef = useRef(find);
  findRef.current = find;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const blocksRef = useRef(view.blocks);
  blocksRef.current = view.blocks;
  const returnFocus = useRef<Element | null>(null);
  const [count, setCount] = useState({ at: -1, n: 0 });
  const [, nudge] = useState(0);

  const allHits = () => hits(root.current, rowsRef.current, blocksRef.current, findRef.current.query.toLowerCase());
  const openFind = () => {
    if (!findRef.current.open) returnFocus.current = document.activeElement;
    setFind((f) => ({ ...f, open: true }));
    window.setTimeout(() => document.querySelector<HTMLInputElement>("[data-find-input]")?.select(), 0);
  };
  const closeFind = () => {
    setFind(closedFind());
    const back = returnFocus.current as HTMLElement | null;
    returnFocus.current = null;
    if (back && back !== document.body && document.contains(back)) back.focus();
    else import("./bus").then(({ composerBus }) => composerBus.focus(thread));
  };
  const onQuery = (query: string) => {
    const next = { ...findRef.current, query, current: null, target: null };
    const all = hits(root.current, rowsRef.current, blocksRef.current, query.toLowerCase());
    setFind(query.trim() ? aim(next, firstInView(all, root.current, handle.current, rowsRef.current, query.toLowerCase()), root.current, handle.current) : next);
  };
  const onStep = (forward: boolean) => setFind((f) => step(f, allHits(), forward, root.current, handle.current));

  // After every draw: marks back over the text, the match aimed at, a search result.
  const onLayout = () => {
    const el = root.current;
    const h = handle.current;
    if (!el || !h) return;
    const f = findRef.current;
    const next = resolveFind(f, el, h, rowsRef.current);
    if (next !== f) setFind(next);
    if (f.open && f.query.trim()) {
      const all = allHits();
      const c = { at: currentIndex(next, all), n: all.length };
      setCount((old) => (old.at === c.at && old.n === c.n ? old : c));
    }
    if (resolveReveal(thread, el, h, rowsRef.current)) nudge((n) => n + 1);
    comments.paintMarks();
  };

  // Asked for from the shell: the latest closures, under a stable registration.
  const finder = useRef<(ask: FindAsk, fresh: boolean) => boolean>(() => false);
  finder.current = (ask, fresh) => {
    if (ask === "open") {
      openFind();
      // What had focus was in the tab just left, out of sight (find.rs).
      if (fresh) returnFocus.current = null;
      return true;
    }
    if (!findRef.current.open) return false;
    onStep(ask === "next");
    return true;
  };
  useEffect(() => {
    const ask = (a: FindAsk, fresh: boolean) => finder.current(a, fresh);
    finders.set(thread, ask);
    return () => {
      if (finders.get(thread) === ask) finders.delete(thread);
    };
  }, [thread]);

  // A search result picked while this thread shows, or before it did.
  useEffect(() => {
    const go = (t: ThreadId) => t === thread && (handle.current?.release(), nudge((n) => n + 1));
    if (hasReveal(thread)) go(thread);
    return onReveal(go);
  }, [thread]);

  // The tab's own keys.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const secondary = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      const inEditor = !!(document.activeElement as HTMLElement | null)?.closest?.(".cm-editor:not(.composer *), .xterm");
      if (secondary && !e.altKey && e.code === "KeyF" && !e.shiftKey && !inEditor) {
        e.preventDefault();
        openFind();
      } else if (secondary && !e.altKey && e.code === "KeyG" && findRef.current.open) {
        e.preventDefault();
        onStep(!e.shiftKey);
      } else if (secondary && !e.altKey && !e.shiftKey && e.code === "KeyL") {
        if (comments.open()) e.preventDefault();
      } else if (e.key === "Escape") {
        if (comments.close(true)) e.preventDefault();
        else if (escInterrupts && !inEditor) {
          const s = document.getSelection();
          if (s && !s.isCollapsed) s.removeAllRanges();
          else if (meta.state === "Running" || meta.state === "Waiting") ipc.stopTurn(thread).catch(() => {});
          e.preventDefault();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // Highlights are the document's: let go of them with the chat.
  useEffect(
    () => () => {
      for (const name of ["chat-find", "chat-find-current", "chat-quote", "chat-quote-live", "chat-flash"])
        (CSS as unknown as { highlights?: { delete(n: string): void } }).highlights?.delete(name);
    },
    [],
  );

  // Stable, or the handle would be let go and taken again on every draw, missing the marks' pass.
  const attach = useCallback((h: TranscriptHandle | null) => {
    handle.current = h;
    if (h) root.current = h.scroller();
  }, []);
  const renderRow = useCallback(
    (row: Row) => <TranscriptRow row={row} blocks={view.blocks} thread={thread} scope={scope} live={live} />,
    [view.blocks, thread, scope, live],
  );
  const empty = view.blocks.length === 0 && !meta.problem;

  return (
    <Ctx.Provider value={ctx}>
      <div className="chat" data-testid="chat">
        <div className="chat-main">
          {empty ? (
            <div className="chat-empty">
              <Games thread={thread} />
            </div>
          ) : (
            <Transcript
              // Made anew per thread, so each opens where it was left.
              key={scope}
              scope={scope}
              rows={rows}
              renderRow={renderRow}
              footer={<Footer view={view} />}
              handle={attach}
              onLayout={onLayout}
              sent={sent}
            />
          )}
          <div ref={flags} className="chat-flags" />
          {find.open && <FindBar find={find} count={count} onQuery={onQuery} onStep={onStep} onClose={closeFind} />}
          {comments.overlay}
        </div>
        <ChildRequests view={view} />
        <div className="chat-composer">
          {LazyComposer ? (
            <Suspense fallback={<div className="chat-composer-placeholder" />}>
              <LazyComposer threadId={thread} projectId={meta.project} onSend={() => handle.current?.follow()} />
            </Suspense>
          ) : (
            <div className="chat-composer-placeholder">The composer isn't built yet.</div>
          )}
        </div>
      </div>
    </Ctx.Provider>
  );
}
