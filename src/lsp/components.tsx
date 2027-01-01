// The language servers in view: the badge in a file's header, the rail's
// bolt with its menu of servers (servers.rs), and a server's log tab.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { Path } from "../ipc";
import { PaneHeader } from "../editor";
import { Icon, MenuPopover, Pill, Tooltip, type MenuEntry } from "../ui";
import { lsp, serverFor, useServers, type ServerView } from "./ipc";
import { badge, boltTint, running, statusLine } from "./status";

/** The state of the server reading `path`, for the file's header; nothing without one. */
export function LspBadge({ path }: { path: Path }) {
  const server = serverFor(useServers(), path);
  if (!server) return null;
  const b = badge(server);
  const text = b.warn ? (
    <Pill color="var(--amber)" background="var(--amber-tint)" className="pill-ui">
      {b.text}
    </Pill>
  ) : (
    <span className="lsp-badge">{b.text}</span>
  );
  return (
    <Tooltip content={b.tooltip} disabled={!b.tooltip}>
      <span className="lsp-badge-wrap" data-testid="lsp-badge">
        {text}
      </span>
    </Tooltip>
  );
}

export interface ServersButtonProps {
  /** View Logs: open the server's log tab (`server_log` with its name and root). */
  onViewLogs: (name: string, root: Path) => void;
}

/**
 * The bolt in the rail, once any server has started: blue while one is
 * busy, amber when one is missing or has crashed. It opens the servers by
 * project, each with its logs, a restart or stop, and how it's doing.
 */
export function ServersButton({ onViewLogs }: ServersButtonProps) {
  const servers = useServers();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (servers.length === 0) return null;
  return (
    <>
      <Tooltip content="Language servers" disabled={open} side="right">
        <button ref={trigger} type="button" className="servers-button" data-open={open || undefined} aria-label="Language servers" aria-haspopup="menu" onClick={() => setOpen(!open)}>
          <Icon name="zap" size={14} style={{ color: boltTint(servers) }} />
        </button>
      </Tooltip>
      <MenuPopover open={open} anchor={trigger.current} entries={() => serversMenu(servers, onViewLogs)} width={260} side="above" align="start" onClose={() => setOpen(false)} />
    </>
  );
}

/** Servers by project, then restarting or stopping them all. */
export function serversMenu(servers: ServerView[], onViewLogs: (name: string, root: Path) => void): MenuEntry[] {
  const entries: MenuEntry[] = [];
  let lastRoot: Path | null = null;
  for (const s of servers) {
    if (s.root !== lastRoot) {
      entries.push({ section: s.folder });
      lastRoot = s.root;
    }
    entries.push({ label: s.name, dot: statusLine(s).dot, submenu: serverMenu(s, onViewLogs) });
  }
  entries.push("separator");
  entries.push({ label: "Restart All Servers", onSelect: () => void lsp.restartAll() });
  entries.push({ label: "Stop All Servers", disabled: !servers.some(running), onSelect: () => void lsp.stopAll() });
  return entries;
}

/** One server: its logs, a restart or stop, an update when Chat installed it, and how it's doing. */
export function serverMenu(s: ServerView, onViewLogs: (name: string, root: Path) => void): MenuEntry[] {
  const line = statusLine(s);
  const entries: MenuEntry[] = [
    { label: "View Logs", onSelect: () => onViewLogs(s.name, s.root) },
    { label: "Restart Server", onSelect: () => void lsp.restart(s.id) },
    { label: "Stop Server", disabled: !running(s), onSelect: () => void lsp.stop(s.id) },
  ];
  if (s.managed) entries.push({ label: "Update Server", onSelect: () => void lsp.update(s.id) });
  entries.push("separator", { label: line.text, dot: line.dot, disabled: true, description: line.more ?? undefined });
  return entries;
}

/** Lines kept, as the backend keeps them. */
const LOG_LINES = 5000;
const ROW = 20;

/** A server's log, following new lines while scrolled to the bottom. */
export function ServerLogView({ name, root }: { name: string; root: Path }) {
  const [lines, setLines] = useState<string[]>([]);
  const server = useServers().find((s) => s.name === name && s.root === root);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const follow = useRef(true);

  useEffect(() => {
    let stopped = false;
    let unlisten: (() => void) | undefined;
    const queued: string[] = [];
    lsp.log(name, root).then(({ key, lines: first }) => {
      if (stopped) return;
      setLines([...first, ...queued]);
      listen<string[]>(`lsp_log:${key}`, (e) => setLines((now) => {
        const next = now.concat(e.payload);
        return next.length > LOG_LINES ? next.slice(next.length - LOG_LINES) : next;
      })).then((fn) => (stopped ? fn() : (unlisten = fn)));
    });
    return () => {
      stopped = true;
      unlisten?.();
    };
  }, [name, root]);

  // New lines are followed only from the bottom: reading further up stays put.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [lines]);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const line = server ? statusLine(server) : null;
  const first = Math.max(0, Math.floor((view.top - 8) / ROW) - 10);
  const last = Math.min(lines.length, Math.ceil((view.top + view.height) / ROW) + 10);
  const longest = lines.reduce((n, l) => Math.max(n, l.length), 0);
  return (
    <div className="server-log">
      <PaneHeader icon="zap" path={`${name} — ${root.split("/").filter(Boolean).pop() ?? root}`}>
        {line && (
          <span className="server-log-state">
            <span className="server-log-dot" style={{ background: line.dot }} />
            <span className="server-log-label">{line.text}</span>
          </span>
        )}
        <span className="server-log-label">{lines.length} lines</span>
      </PaneHeader>
      <div
        ref={scroller}
        className="server-log-body"
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollTop >= el.scrollHeight - el.clientHeight - 48;
          setView({ top: el.scrollTop, height: el.clientHeight });
        }}
      >
        {lines.length === 0 ? (
          <div className="server-log-empty">Nothing logged yet.</div>
        ) : (
          <div className="server-log-lines" style={{ height: lines.length * ROW + 16, minWidth: `calc(${longest}ch + 24px)` }}>
            {lines.slice(first, last).map((text, i) => {
              const n = first + i;
              // Messages in brief read quieter than what the server itself printed.
              const rest = text.slice(text.indexOf("  ") + 2);
              const quiet = rest.startsWith("→") || rest.startsWith("←");
              return (
                <div key={n} className="server-log-line" data-quiet={quiet || undefined} style={{ top: 8 + n * ROW }}>
                  {text}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
