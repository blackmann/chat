// The project's threads (chrome.rs's threads_view): a search over titles and
// what was said (paragraphs that matched show under their thread), the sort,
// a new thread; then Today, Yesterday and Older, each thread its state and
// title. Threads left alone for days fade back; a right click opens one in
// a window of its own.
import { useEffect, useRef, useState } from "react";
import { ipc, isBusy, useSettings, type AgentSpec, type Found, type Settings, type ThreadState, type ThreadSummary } from "../ipc";
import { Button, Icon, type IconName, MenuButton, ScrollArea, SearchInput, Spinner, Tooltip, useContextMenu } from "../ui";
import { keysFor } from "./commands";
import { revealParagraph } from "../chat";
import { agentGlyph } from "../composer/footer";
import { useCurrent } from "./current";
import { openDetached } from "./menus";
import { goToThread, newThread, selectThread } from "./workspace";

const updateSettingsSafe = (patch: Partial<Settings>) => ipc.updateSettings(patch).catch(() => {});

/** Threads with nothing new for three days fade back in the list. */
const STALE_THREAD_MS = 3 * 24 * 60 * 60 * 1000;

type Day = "Today" | "Yesterday" | "Older";

/** Each thread's section, by the day its sort time falls on. A new thread
 *  leads; a busy one counts as active now; one with no times is older. */
export function sections(threads: ThreadSummary[], sort: "last_active" | "created", now = Date.now()): [Day, ThreadSummary][] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const yesterday = today.getTime() - 24 * 60 * 60 * 1000;
  const key = (t: ThreadSummary) => (t.blank ? now : sort === "last_active" ? (isBusy(t.state) ? now : t.active_at) : t.created_at);
  const day = (at: number | null): Day => (at == null ? "Older" : at >= today.getTime() ? "Today" : at >= yesterday ? "Yesterday" : "Older");
  return threads.filter((t) => !t.hidden).map((t) => [day(key(t)), t]);
}

/** Whether every word of `query` is in `text`, whatever the case. */
const matchesTitle = (text: string, query: string) => query.split(/\s+/).every((w) => text.toLowerCase().includes(w));

export function ThreadsPanel() {
  const { project, view, threads } = useCurrent();
  const settings = useSettings();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ project: number; query: string; found: Map<number, Found> } | null>(null);
  const sort = settings?.thread_sort ?? "last_active";

  // What was said is searched once typing pauses.
  useEffect(() => {
    const q = query.trim();
    if (!q || project == null) return setHits(null);
    const t = window.setTimeout(() => {
      ipc
        .searchThreads(project.id, q)
        .then((found) => setHits({ project: project.id, query: q, found: new Map(found.map((f) => [f.thread, f])) }))
        .catch(() => setHits({ project: project.id, query: q, found: new Map() }));
    }, 200);
    return () => window.clearTimeout(t);
  }, [query, project?.id]);

  // Each project keeps its own search.
  const searches = useRef(new Map<number, string>());
  const last = useRef<number | null>(null);
  useEffect(() => {
    if (last.current != null) searches.current.set(last.current, query);
    last.current = project?.id ?? null;
    setQuery(project ? (searches.current.get(project.id) ?? "") : "");
  }, [project?.id]);

  const q = query.trim().toLowerCase();
  const current = hits && hits.project === project?.id && hits.query === query.trim() ? hits.found : null;
  const searching = !!q && !current;
  const rows: React.ReactNode[] = [];
  let section: Day | null = null;
  let shown = 0;
  for (const [day, t] of sections(threads ?? [], sort)) {
    const hit = current?.get(t.id);
    if (q && !hit && !matchesTitle(t.title, q)) continue;
    shown++;
    if (section !== day) {
      section = day;
      rows.push(
        <div key={`day-${day}`} className="threads-day" data-first={shown === 1 || undefined}>
          {day}
        </div>,
      );
    }
    rows.push(<ThreadRow key={t.id} thread={t} active={view?.thread === t.id} />);
    if (hit) rows.push(<Hits key={`hits-${t.id}`} found={hit} onPick={(block, nth) => project && goToThread(project.id, t.id).then(() => revealParagraph(t.id, block, nth, query))} />);
  }

  return (
    <div className="threads-panel">
      <div className="threads-search">
        <SearchInput plain value={query} onChange={setQuery} placeholder="Search threads..." aria-label="Search threads" />
        <MenuButton
          variant="ghost"
          size="md"
          icon="sort-descending"
          tooltip={sort === "last_active" ? "Sorted by last active" : "Sorted by created"}
          width={180}
          entries={() => [
            { section: "Sort threads by" },
            { label: "Last active", checked: sort === "last_active", onSelect: () => updateSettingsSafe({ thread_sort: "last_active" }) },
            { label: "Created", checked: sort === "created", onSelect: () => updateSettingsSafe({ thread_sort: "created" }) },
          ]}
        />
        <Button variant="ghost" size="md" icon="compose" tooltip="New thread" keys={keysFor("new_thread")} onClick={() => newThread()} />
      </div>
      <ScrollArea className="threads-list" page="var(--chrome)">
        <div className="threads-rows">
          {rows}
          {searching ? (
            <div className="thread-row thread-searching">
              <span className="thread-mark">
                <Spinner size={11} color="var(--muted)" />
              </span>
              Searching…
            </div>
          ) : (
            shown === 0 && <div className="threads-empty">{q ? "No matches" : "No threads yet"}</div>
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

const STATE_WORD: Record<ThreadState, string> = { Running: "Working", Waiting: "Waiting for your answer", Done: "Finished", Failed: "Failed", Idle: "Idle" };

/** The icon of whose model the last turn ran on, else of the thread's agent:
 *  the thread may have been handed to another since. */
function threadGlyph(model: string | null, agent: AgentSpec | undefined): IconName {
  if (model && /opus|sonnet|haiku|fable|claude/i.test(model)) return "claude";
  if (model && /gpt|codex/i.test(model)) return "open-ai";
  return agentGlyph(agent);
}

/** A thread's state as a small leading mark: once finished, its agent's icon, blue while unread. */
export function StateMark({ state, unread, glyph }: { state: ThreadState; unread: boolean; glyph: IconName }) {
  switch (state) {
    case "Running":
      return <Spinner size={11} />;
    case "Waiting":
      return <Icon name="circle-dot" size={13} className="blue" />;
    case "Done":
      return <Icon name={glyph} size={13} className={`state-done ${unread ? "blue" : "quiet"}`} />;
    case "Idle":
      return <Icon name="circle-dashed" size={13} className="quiet" />;
    case "Failed":
      return <Icon name="triangle-alert" size={13} className={unread ? "red" : "quiet"} />;
  }
}

function ThreadRow({ thread: t, active }: { thread: ThreadSummary; active: boolean }) {
  const settings = useSettings();
  const stale = !active && !t.unread && !isBusy(t.state) && t.active_at != null && Date.now() - t.active_at > STALE_THREAD_MS;
  const menu = useContextMenu(() => [{ label: "Open in new window", icon: "external-link", onSelect: () => openDetached({ thread: t.id, project: t.project }) }], { width: 180 });
  return (
    <>
      <Tooltip content={[t.agent_name, t.model, STATE_WORD[t.state]].filter(Boolean).join(" · ")} side="right">
        <div className="thread-row" data-active={active || undefined} data-stale={stale || undefined} role="button" onClick={() => selectThread(t.id)} onContextMenu={menu.onContextMenu}>
          <span className="thread-mark">
            <StateMark state={t.state} unread={t.unread} glyph={threadGlyph(t.model, settings?.agents[t.agent])} />
          </span>
          <span className="thread-title">{t.title}</span>
          {t.children_running > 0 && <span className="thread-children">{t.children_running} running</span>}
        </div>
      </Tooltip>
      {menu.menu}
    </>
  );
}

/** The paragraphs that matched, under the thread they're from, matches in bold. */
function Hits({ found, onPick }: { found: Found; onPick: (block: number, nth: number) => void }) {
  return (
    <div className="thread-hits">
      {found.snippets.map((s, i) => {
        const parts: React.ReactNode[] = [];
        let at = 0;
        // Rust's ranges come as { start, end }.
        for (const mark of s.marks as unknown as ([number, number] | { start: number; end: number })[]) {
          const [from, to] = Array.isArray(mark) ? mark : [mark.start, mark.end];
          // Marks are byte offsets into UTF-8; the text is sliced by them as the backend made them.
          const [a, b] = [charAt(s.text, from), charAt(s.text, to)];
          if (a > at) parts.push(s.text.slice(at, a));
          parts.push(<mark key={a}>{s.text.slice(a, b)}</mark>);
          at = b;
        }
        parts.push(s.text.slice(at));
        return (
          <div key={i} className="thread-hit" role="button" onClick={() => onPick(s.block, s.nth)}>
            {parts}
          </div>
        );
      })}
      {found.more > 0 && (
        <div className="thread-hits-more">
          {found.more} more match{found.more === 1 ? "" : "es"}
        </div>
      )}
    </div>
  );
}

/** The string index of UTF-8 byte offset `byte` in `text`. */
function charAt(text: string, byte: number): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    if (bytes >= byte) return i;
    const code = text.codePointAt(i)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (code >= 0x10000) i++;
  }
  return text.length;
}
