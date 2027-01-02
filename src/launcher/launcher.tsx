// The ⌘ K panel (launcher.rs): one box to jump to a tab, a thread or a
// project, or to run any of the app's commands; `#` searches the project's
// symbols and `@` the current file's, through their language servers.
// 560 wide, at most 440 tall, 72 from the top; a 40px box, 30px rows.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { Path } from "../ipc";
import { lsp, jump, type LspSymbol, type Symbols } from "../lsp";
import { FileIcon, Icon, Kbd, Line, overlayRoot, type IconName } from "../ui";
import { items, kindLook, LAUNCHER_COMMANDS, mode, rankSymbols, symbolDetail, type Item, type Section } from "./rank";

/** A row's height in the list. */
const ROW = 30;
/** The most the list may take of the panel's height, below the box to type in. */
const LIST_MAX = 398;
/** The line under the symbols saying servers are still at work. */
const FOOTER = 26;
/** How long typing rests before the servers are asked. */
const SYMBOL_DELAY = 120;
/** How often a search asks again while a server is starting or indexing. */
const RECHECK = 1000;
/** How long a search waits for a server that's still starting. */
const SERVER_WAIT = 10 * 60 * 1000;

/** A command as the shell's registry has it (src/app/commands.ts). */
export interface LauncherCommand {
  id: string;
  title: string;
  /** Bindings, the shown one first. */
  keys?: string[];
  icon?: IconName;
  run: () => void;
}

export interface LauncherTab {
  id: number;
  name: string;
  detail?: string;
  icon: IconName;
  /** A file's tab: its own icon by extension. */
  file?: Path;
}

export interface LauncherThread {
  id: number;
  project: number;
  title: string;
  /** The project's name, when there are several. */
  detail?: string;
  icon: IconName;
  activeAt: number | null;
}

export interface LauncherProject {
  id: number;
  name: string;
}

export interface LauncherProps {
  open: boolean;
  onClose: () => void;
  /** Typed in the box as it opens: `#` (⌘ T) or `@` (⌘ R). Bump `openKey` to apply it again while open. */
  prefix?: string;
  openKey?: number;
  /** The current project's tabs but the one showing and the chat. */
  tabs: LauncherTab[];
  /** Threads with something in them, but the one showing, from every project. */
  threads: LauncherThread[];
  /** The registry's commands; those the panel knows are named and ordered as it names them. */
  commands: LauncherCommand[];
  /** Projects but the current one (offered once something is typed). */
  projects: LauncherProject[];
  onTab: (id: number) => void;
  onThread: (project: number, id: number) => void;
  onProject: (id: number) => void;
  /** The current project's folders, for `#`. */
  roots: Path[];
  /** The file in the current tab, for `@`. */
  file: Path | null;
  /** A path as listed after a symbol's name. */
  relative: (path: Path) => string;
  /** A symbol picked; by default, a jump to it (Back comes back). */
  onSymbol?: (symbol: LspSymbol) => void;
}

type Target = { kind: "command"; run: () => void } | { kind: "tab"; id: number } | { kind: "thread"; project: number; id: number } | { kind: "project"; id: number };

/** The registry's commands as the panel lists them: known ones first, in its order, under its names. */
export function launcherCommands(commands: LauncherCommand[]): Item<Target>[] {
  const byId = new Map(commands.map((c) => [c.id, c]));
  const known = LAUNCHER_COMMANDS.flatMap((k) => {
    const c = byId.get(k.id) ?? (k.id === "find_in_thread" ? byId.get("find") : undefined);
    return c ? [{ ...c, title: k.title, icon: c.icon ?? k.icon }] : [];
  });
  const listed = new Set(known.map((c) => c.id));
  const rest = commands.filter((c) => !listed.has(c.id) && !(c.id === "find" && known.some((k) => k.title === "Find in Thread")));
  return [...known, ...rest].map((c) => ({
    icon: c.icon ?? "sparkle",
    name: c.title,
    detail: "",
    keys: c.keys?.[0],
    section: "Commands" as Section,
    target: { kind: "command", run: c.run },
  }));
}

interface SymbolState {
  /** What `found` answers: `#` and the query, or `@` and the file. */
  key: string | null;
  found: (LspSymbol & { detail: string })[];
  note: string | null;
  pending: string | null;
}

const NO_SYMBOLS: SymbolState = { key: null, found: [], note: null, pending: null };

export function Launcher(props: LauncherProps) {
  if (!props.open) return null;
  return createPortal(<Panel {...props} />, overlayRoot());
}

function Panel({ onClose, prefix = "", openKey = 0, tabs, threads, commands, projects, onTab, onThread, onProject, roots, file, relative, onSymbol }: LauncherProps) {
  const [value, setValue] = useState(prefix);
  const [selected, setSelected] = useState(0);
  const [symbols, setSymbols] = useState<SymbolState>(NO_SYMBOLS);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const m = mode(value);
  const symbolMode = m.kind !== "everything";

  // What had the keys as it opened, given them back when it's dismissed.
  const before = useRef<Element | null>(null);
  useLayoutEffect(() => {
    setValue(prefix);
    setSelected(0);
    const had = document.activeElement;
    if (had !== input.current) before.current = had;
    input.current?.focus();
  }, [openKey, prefix]);
  const dismiss = () => {
    onClose();
    const back = before.current as HTMLElement | null;
    if (back && back !== document.body && document.contains(back)) back.focus();
  };

  const listed = useMemo(() => {
    if (symbolMode) return [];
    const item = (i: Omit<Item<Target>, "detail"> & { detail?: string }): Item<Target> => ({ detail: "", ...i });
    return items<Target>(
      {
        tabs: tabs.map((t) => item({ icon: t.icon, file: t.file, name: t.name, detail: t.detail, section: "Open tabs", target: { kind: "tab", id: t.id } })),
        threads: threads.map((t) => ({ ...item({ icon: t.icon, name: t.title, detail: t.detail, section: "Recent threads", target: { kind: "thread", project: t.project, id: t.id } }), activeAt: t.activeAt })),
        commands: launcherCommands(commands),
        projects: projects.map((p) => item({ icon: "folder", name: p.name, detail: "Project", section: "Projects", target: { kind: "project", id: p.id } })),
      },
      value,
    );
  }, [symbolMode, tabs, threads, commands, projects, value]);

  // Ask the servers when what's typed calls for it: each workspace query, or
  // each file's symbols once (they're filtered here); and while a server is
  // still starting or indexing, ask again every so often.
  const key = m.kind === "workspace" ? `#${m.query}` : m.kind === "file" ? `@${file ?? ""}` : null;
  useEffect(() => {
    if (!key) return setSymbols(NO_SYMBOLS);
    if (m.kind === "file" && !file) return setSymbols({ ...NO_SYMBOLS, key, note: "Open a file to search its symbols." });
    if (m.kind === "workspace" && !m.query) return setSymbols({ ...NO_SYMBOLS, key, note: "Type a symbol's name." });
    // A file's list stays while its next is fetched; a query's goes stale.
    setSymbols((now) => (m.kind === "file" && now.key === key ? now : { ...NO_SYMBOLS, key, note: "Searching…" }));
    let live = true;
    let timer = 0;
    const started = Date.now();
    const ask = async () => {
      if (!live) return;
      let answer: Symbols;
      try {
        answer = m.kind === "file" ? await lsp.documentSymbols(file!) : await lsp.workspaceSymbols(roots, m.query);
      } catch (e) {
        answer = { symbols: [], asked: 0, pending: [], errors: [String(e)] };
      }
      if (!live) return;
      const waiting = answer.pending.length > 0 && Date.now() - started < SERVER_WAIT;
      const pending = waiting ? answer.pending.join(", ") : null;
      if (answer.asked === 0) {
        const note = pending ? `Waiting for ${pending}` : m.kind === "file" ? "No language server for this file." : "No language server is running. Open a file of the project to start one.";
        setSymbols({ key, found: [], note, pending: null });
      } else {
        const inFile = m.kind === "file";
        const found = answer.symbols.map((s) => ({ ...s, detail: symbolDetail(s.kind, s.container, s.range.start.line, inFile ? null : relative(s.path)) }));
        const note = answer.errors[0] && found.length === 0 ? answer.errors[0] : pending ? "Nothing yet." : "No symbols match.";
        setSymbols((now) => {
          const same = now.found.length === found.length && now.found.every((a, i) => a.name === found[i].name && a.path === found[i].path && a.range.start.line === found[i].range.start.line && a.range.start.character === found[i].range.start.character);
          if (!same) setSelected(0);
          return { key, found: same ? now.found : found, note, pending };
        });
      }
      if (waiting) timer = window.setTimeout(ask, RECHECK);
    };
    timer = window.setTimeout(ask, m.kind === "file" ? 0 : SYMBOL_DELAY);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [key, file, roots.join("\n")]);

  const shown = useMemo(() => (symbolMode ? rankSymbols(symbols.found.map((s) => s.name), m.query, m.kind === "file") : []), [symbolMode, symbols.found, m.query, m.kind]);
  const count = symbolMode ? shown.length : listed.length;
  const pick = Math.min(selected, Math.max(0, count - 1));

  useLayoutEffect(() => {
    list.current?.querySelector(`[data-row="${pick}"]`)?.scrollIntoView({ block: "nearest" });
  }, [pick]);

  const choose = (index: number) => {
    if (symbolMode) {
      const s = symbols.found[shown[index]];
      if (!s) return;
      onClose();
      if (onSymbol) onSymbol(s);
      else jump({ path: s.path, line: s.range.start.line, character: s.range.start.character });
      return;
    }
    const item = listed[index];
    if (!item) return;
    // What's picked decides where focus goes; what had it may not be showing any more.
    onClose();
    const t = item.target;
    if (t.kind === "command") t.run();
    else if (t.kind === "tab") onTab(t.id);
    else if (t.kind === "thread") onThread(t.project, t.id);
    else onProject(t.id);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) setSelected((pick + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(pick);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
    }
  };

  let body: ReactNode;
  if (symbolMode && shown.length) {
    body = <SymbolList symbols={symbols.found} shown={shown} selected={pick} room={LIST_MAX - (symbols.pending ? FOOTER : 0)} onPick={choose} listRef={list} />;
  } else {
    const typed = value.trim().length > 0;
    let section = "";
    body = (
      <div ref={list} className="launcher-list">
        <div className="launcher-items">
          {listed.map((item, i) => {
            const heading = !typed && item.section !== section ? ((section = item.section), true) : false;
            return (
              <Fragment key={i}>
                {heading && <div className="launcher-heading" data-first={i === 0 || undefined}>{item.section}</div>}
                <div className="launcher-row" data-row={i} data-selected={i === pick || undefined} onClick={() => choose(i)}>
                  {item.file ? <FileIcon path={item.file} /> : <Icon name={item.icon} size={14} className="launcher-icon" />}
                  <Line text={item.name} detail={item.detail || undefined} detailColor="var(--quiet)" />
                  {item.keys && <Kbd keys={item.keys} />}
                </div>
              </Fragment>
            );
          })}
          {listed.length === 0 && <div className="launcher-note">{(symbolMode && symbols.note) || "Nothing matches."}</div>}
        </div>
      </div>
    );
  }

  return (
    <div
      className="launcher-backdrop"
      onPointerDown={(e) => {
        // Kept from moving the keys to the page under it.
        e.preventDefault();
        dismiss();
      }}
    >
      <div className="launcher" role="dialog" aria-label="Launcher" onPointerDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="launcher-box">
          <Icon name="search" size={16} className="launcher-glass" />
          <input
            ref={input}
            className="launcher-input"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="Search tabs, threads and commands, # for symbols, @ in this file…"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setSelected(0);
              list.current?.scrollTo({ top: 0 });
            }}
          />
        </div>
        {body}
        {symbolMode && symbols.pending && (
          <div className="launcher-pending" data-testid="launcher-pending">
            <Icon name="loader-circle" size={12} className="launcher-spin" />
            <span className="launcher-pending-text">{symbols.pending} — more symbols may follow</span>
          </div>
        )}
      </div>
    </div>
  );
}

/** The symbols found, drawing only the rows in view: a file can have thousands. */
function SymbolList({
  symbols,
  shown,
  selected,
  room,
  onPick,
  listRef,
}: {
  symbols: (LspSymbol & { detail: string })[];
  shown: number[];
  selected: number;
  room: number;
  onPick: (i: number) => void;
  listRef: RefObject<HTMLDivElement | null>;
}) {
  const [top, setTop] = useState(0);
  // Tall enough for what's listed, up to what the panel has room for.
  const height = Math.min(shown.length * ROW + 8, room);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const y = 4 + selected * ROW;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y + ROW - el.clientHeight;
  }, [selected]);
  const first = Math.max(0, Math.floor(top / ROW) - 6);
  const last = Math.min(shown.length, Math.ceil((top + height) / ROW) + 6);
  return (
    <div ref={listRef} className="launcher-symbols" style={{ height }} onScroll={(e) => setTop(e.currentTarget.scrollTop)}>
      <div style={{ height: shown.length * ROW + 8, position: "relative" }}>
        {shown.slice(first, last).map((index, k) => {
          const n = first + k;
          const s = symbols[index];
          const [icon, tint] = kindLook(s.kind);
          return (
            <div key={n} className="launcher-symbol-slot" style={{ top: 4 + n * ROW }}>
              <div className="launcher-row launcher-symbol" data-selected={n === selected || undefined} onClick={() => onPick(n)}>
                <Icon name={icon} size={14} style={{ color: tint }} />
                {/* Its name in the code font, its whereabouts after in the interface's. */}
                <span className="launcher-symbol-name">{s.name}</span>
                <span className="launcher-symbol-detail">{s.detail}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
