// The side panel's Files page (side.rs's files_page): the open tabs above
// the project's tree, split by a handle. Rows show Git's view of each file
// (a letter, or a dot on a folder for what's beneath it); what Git ignores
// fades back. New files and folders are named in place; rows drag onto
// folders to move; Finder's files drop in to be copied; ⌘ ⌫ sends the row
// last clicked to the Trash.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ipc, useSettings, type Entry, type Path } from "../ipc";
import { notice } from "../lsp";
import { confirm, EmptyState, FileIcon, Icon, Line, Resizer, ScrollArea, SectionHeading, splitPath, toast, useContextMenu, type MenuEntry } from "../ui";
import { Tooltip } from "../ui";
import { changeMark, changeWeight, entryStatus, useCurrent, useGit } from "./current";
import { startDrag } from "./drag";
import { announceMoved, announceTrashed, dragOut, moveCursorLines, movedTo, outside } from "./file-events";
import { dropEdits, moveEdits, saveAllBuffers, unsavedUnder } from "./file-tab";
import { onDrop } from "./drops";
import { home } from "./env";
import { linkEntries, openDetached, openWithItem, revealItem, TRASH } from "./menus";
import { tabName } from "./names";
import { usePages } from "../browser";
import { tabMenuEntries } from "./tab-strip";
import { useChrome } from "./chrome-state";
import { FindFile } from "../search";
import { fixed, folderName, relative, tabGlyph, type Tab } from "./tabs";
import * as ws from "./workspace";

/** Where a new file or folder is being named. */
interface Creating {
  dir: Path;
  folder: boolean;
}

/** The Files page's asks from outside (the heading's New file button). */
export const filesRequests = { create: null as ((folder: boolean) => void) | null };

export function FilesPage() {
  const { roots, view, tab } = useCurrent();
  const [split, setSplit] = useState(160);
  const { findFile } = useChrome();
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    if (findFile) setFinding(true);
  }, [findFile]);
  if (!roots.length) {
    return <EmptyState icon="files" title="No folder" detail="Chats aren't tied to a project. Add one from the rail to browse its files." />;
  }
  if (finding) {
    return <FindFile roots={roots} focusKey={findFile} onOpen={(path) => ws.openTab({ kind: "file", path })} onClose={() => setFinding(false)} />;
  }
  const open = (view?.tabs ?? []).filter((t) => t.kind.kind !== "chat");
  const tree = <Tree roots={roots} expanded={view?.expanded ?? []} showing={tab?.kind.kind === "file" ? tab.kind.path : null} />;
  // One shape with or without open tabs: the tree stays the same one as the
  // first file opens, with its picked row and the keys.
  return (
    <div className="files-split">
      {open.length > 0 && (
        <div key="open" className="files-open" style={{ height: split }}>
          <SectionHeading title="Open" count={open.length} />
          <OpenTabs tabs={open} active={view?.active ?? -1} roots={roots} />
          <Resizer label="Resize open tabs" edge="bottom" size={split} min={56} max={600} onResize={setSplit} onReset={() => setSplit(160)} />
        </div>
      )}
      <div key="project" className="files-project">
        {open.length > 0 && <SectionHeading title="Project" />}
        {tree}
      </div>
    </div>
  );
}

/** Every tab but the chat, pinned ones held still above the rest. */
function OpenTabs({ tabs, active, roots }: { tabs: Tab[]; active: number; roots: Path[] }) {
  // Pages' titles name their tabs.
  usePages();
  const pinned = tabs.filter(fixed);
  const rest = tabs.filter((t) => !fixed(t));
  const row = (t: Tab) => <OpenTab key={t.id} tab={t} active={t.id === active} roots={roots} others={tabs.some((o) => o.id !== t.id && !fixed(o))} />;
  return (
    <>
      {pinned.length > 0 && <div className="files-pinned">{pinned.map(row)}</div>}
      <ScrollArea className="files-open-list">
        <div className="side-rows">{rest.map(row)}</div>
      </ScrollArea>
    </>
  );
}

function OpenTab({ tab, active, roots, others }: { tab: Tab; active: boolean; roots: Path[]; others: boolean }) {
  const { threads, thread } = useCurrent();
  const kind = tab.kind;
  let [name, detail] = tabName(kind, { roots, threads, meta: thread?.meta ?? null, blocks: thread?.blocks ?? null });
  if (kind.kind === "file") [name, detail] = splitPath(relative(kind.path, roots, home));
  const menu = useContextMenu(() => tabMenuEntries(tab, { others, inRepo: true, missing: false }));
  return (
    <>
      <div
        className="side-row clickable open-tab"
        data-on={active || undefined}
        role="button"
        onClick={() => ws.activate(tab.id)}
        onAuxClick={(e) => e.button === 1 && ws.closeTab(tab.id)}
        onContextMenu={(e) => {
          e.stopPropagation();
          menu.onContextMenu(e);
        }}
      >
        {kind.kind === "file" ? <FileIcon path={kind.path} size={14} /> : <Icon name={tabGlyph(kind)} size={14} className={kind.kind.includes("diff") ? "amber" : active && kind.kind === "browser" ? "blue" : "muted"} />}
        <Line text={name} detail={detail} detailColor="var(--quiet)" className="grow" />
        {!fixed(tab) && (
          <span className="open-tab-close">
            <Tooltip content="Close tab" keys="secondary-w">
              <button
                type="button"
                className="button"
                data-variant="ghost"
                data-size="xs"
                data-square
                aria-label="Close tab"
                onClick={(e) => {
                  e.stopPropagation();
                  ws.closeTab(tab.id);
                }}
              >
                <Icon name="x" size={12} />
              </button>
            </Tooltip>
          </span>
        )}
      </div>
      {menu.menu}
    </>
  );
}

interface Row {
  depth: number;
  entry: Entry;
}

/** How long a drag rests on a closed folder before it opens, as in Finder. */
const SPRING_DELAY = 600;

/** Paths handed to macOS from a Files row: dropped back on the page, they move rather than copy. */
let draggedOut: Path[] | null = null;
if (typeof document !== "undefined") document.addEventListener("pointerdown", () => (draggedOut = null), true);

function Tree({ roots, expanded, showing }: { roots: Path[]; expanded: Path[]; showing: Path | null }) {
  const { thread } = useCurrent();
  const settings = useSettings();
  const [listings, setListings] = useState<Map<Path, Entry[]>>(new Map());
  const [selected, setSelected] = useState<Path | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [landing, setLanding] = useState<Path | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const snapshots = useGit(roots);
  const single = roots.length === 1 ? roots[0] : null;
  const open = useMemo(() => new Set(expanded), [expanded]);

  /** Read the showing folders again: the roots and every open folder beneath them. */
  const refresh = useCallback(async () => {
    const dirs = [...roots, ...expanded];
    const read = await Promise.all(
      dirs.map((dir) =>
        ipc
          .listDir(dir, false)
          .then((entries) => [dir, entries] as const)
          .catch(() => [dir, [] as Entry[]] as const),
      ),
    );
    setListings(new Map(read));
  }, [roots.join("\n"), expanded.join("\n")]);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  // Git says when files come and go in a repository.
  const gitKey = snapshots.map((s) => s?.entries.map((e) => e.path + e.index + e.worktree).join() ?? "").join("|");
  useEffect(() => {
    refresh();
  }, [gitKey]);

  // Git's view of every file, by absolute path; the thread's edits outside any repository count too.
  const changes = thread?.meta.changes;
  const changed = useMemo(() => {
    const map = new Map<Path, string>();
    const repos: Path[] = [];
    snapshots.forEach((s, i) => {
      if (!s) return;
      repos.push(roots[i], s.root);
      for (const e of s.entries) map.set(`${s.root}/${e.path}`, entryStatus(e));
    });
    // Inside a repository Git has the final word: a committed file is clean
    // even though the thread's agent touched it.
    for (const c of changes ?? []) {
      if (repos.some((r) => c.path === r || c.path.startsWith(r + "/"))) continue;
      if (!map.has(c.path)) map.set(c.path, c.created ? "A" : "M");
    }
    return map;
  }, [snapshots, changes, roots.join("\n")]);
  const inside = (folder: Path) => {
    let best: string | null = null;
    for (const [path, status] of changed) {
      if (path.startsWith(folder + "/") && (!best || changeWeight(status) > changeWeight(best))) best = status;
    }
    return best;
  };

  const toggle = (path: Path) => ws.setExpanded(open.has(path) ? expanded.filter((p) => p !== path) : [...expanded, path]);

  /** `dir` and the folders above it, open (a project's only folder is the page itself). */
  const shownIn = (dir: Path, list: Path[] = expanded) => {
    const root = roots.filter((r) => dir === r || dir.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0];
    if (!root) return list;
    const add: Path[] = [];
    for (let d = dir; d.length >= root.length; d = parentOf(d)) {
      if (d !== root || !single) add.push(d);
      if (d === root) break;
    }
    return [...new Set([...list, ...add])];
  };

  // A drag resting on a closed folder opens it after a moment.
  const spring = useRef<{ path: Path; timer: number } | null>(null);
  const springAt = (path: Path | null) => {
    if (spring.current?.path === path) return;
    if (spring.current) window.clearTimeout(spring.current.timer);
    spring.current = null;
    if (!path) return;
    const timer = window.setTimeout(() => {
      spring.current = null;
      const now = ws.view()?.expanded ?? [];
      if (!now.includes(path)) ws.setExpanded([...now, path]);
    }, SPRING_DELAY);
    spring.current = { path, timer };
  };
  /** The closed folder row under (x, y), if any. */
  const closedAt = (el: Element | null) => el?.closest<HTMLElement>(".tree-row[data-closed]")?.dataset.closed ?? null;

  const rows: Row[] = [];
  const walk = (dir: Path, depth: number) => {
    for (const entry of listings.get(dir) ?? []) {
      rows.push({ depth, entry });
      if (entry.dir && open.has(entry.path)) walk(entry.path, depth + 1);
    }
  };
  if (single) walk(single, 0);
  else
    for (const root of roots) {
      rows.push({ depth: 0, entry: { name: folderName(root), path: root, dir: true, ignored: false } });
      if (open.has(root)) walk(root, 1);
    }

  /** Make what was named; a name that can't be used says why and keeps the field open. */
  const create = async (name: string): Promise<string | null> => {
    const at = creating;
    const trimmed = name.trim().replace(/\/+$/, "");
    if (!at || !trimmed) {
      setCreating(null);
      return null;
    }
    let made: Path;
    try {
      made = await ipc.createPath(at.dir, trimmed, at.folder);
    } catch (error) {
      return String(error);
    }
    setCreating(null);
    ws.setExpanded(shownIn(at.folder ? made : parentOf(made)));
    await refresh();
    setSelected(made);
    if (!at.folder) ws.openTab({ kind: "file", path: made });
    return null;
  };
  const startCreate = (dir: Path, folder: boolean) => {
    ws.setExpanded(shownIn(dir));
    setCreating({ dir, folder });
  };
  // The heading's New file goes beside the file showing, or at the top of the project.
  filesRequests.create = (folder) => {
    const beside = showing ? parentOf(showing) : null;
    startCreate(beside && roots.some((r) => beside === r || beside.startsWith(r + "/")) ? beside : roots[0], folder);
  };
  useEffect(
    () => () => {
      filesRequests.create = null;
    },
    [],
  );

  const trash = async (path: Path) => {
    // A project's own folder is removed from the rail, not thrown away.
    if (roots.includes(path)) return;
    const name = path.split("/").pop();
    const dir = [...listings.values()].flat().find((e) => e.path === path)?.dir ?? false;
    const lost = unsavedUnder(path);
    const detail = dir
      ? lost
        ? `Everything inside goes with it, and unsaved edits to its files are lost. You can get the rest back from the ${TRASH}.`
        : `Everything inside goes with it. You can get it back from the ${TRASH}.`
      : lost
        ? `Your unsaved edits are lost. You can get the rest back from the ${TRASH}.`
        : `You can get it back from the ${TRASH}.`;
    const yes = await confirm({ title: `Move “${name}” to the ${TRASH}?`, detail, action: `Move to ${TRASH}`, danger: true });
    if (!yes) return;
    try {
      await ipc.trashPath(path);
    } catch (error) {
      return notice(`Couldn't move to the ${TRASH}: ${error}`);
    }
    // Dropped before anything closes: closing would save them, and write the file back.
    dropEdits(path);
    announceTrashed(path);
    // What was open on it, or inside it, closes.
    for (const t of ws.view()?.tabs ?? []) {
      if (t.kind.kind === "file" && movedTo(t.kind.path, path, path) != null) await ws.closeTab(t.id, { force: true });
    }
    ws.setExpanded((ws.view()?.expanded ?? []).filter((p) => movedTo(p, path, path) == null));
    if (selected && movedTo(selected, path, path) != null) setSelected(null);
    refresh();
  };

  const move = async (from: Path, dir: Path) => {
    if (from === dir || parentOf(from) === dir || dir.startsWith(from + "/")) return;
    // Edits that save themselves are written before the file goes; those
    // waiting for ⌘ S travel with their editor.
    if ((settings?.save_mode ?? "focus_change") !== "manual") await saveAllBuffers(from);
    let to: Path;
    try {
      to = await ipc.movePath(from, dir);
    } catch (error) {
      return notice(`Couldn't move: ${error}`);
    }
    // Held edits, cursor lines, tabs (pinned and all) and open folders follow
    // what moved; a tab keeps its place, and its server hears the new path.
    moveEdits(from, to);
    moveCursorLines(from, to);
    for (const t of ws.view()?.tabs ?? []) {
      const moved = t.kind.kind === "file" ? movedTo(t.kind.path, from, to) : null;
      if (moved != null) ws.replaceTab(t.id, { kind: "file", path: moved });
    }
    announceMoved(from, to);
    const now = (ws.view()?.expanded ?? []).map((p) => movedTo(p, from, to) ?? p);
    ws.setExpanded(shownIn(dir, now));
    setSelected((s) => (s ? (movedTo(s, from, to) ?? s) : s));
    refresh();
  };

  // Finder's files dropped on a folder (or beside a file) are copied in.
  useEffect(
    () =>
      onDrop(
        "files",
        async (paths, target) => {
        springAt(null);
        const dir = target.dataset.dir;
        if (!dir) return;
        // A row dragged out and back: moved, as a drag within the page is.
        const own = draggedOut && draggedOut.length === paths.length && paths.every((p, i) => p === draggedOut![i]);
        draggedOut = null;
        if (own) return void move(paths[0], dir);
        const copied = await ipc.copyInto(paths, dir).catch((e) => [{ Err: String(e) }]);
        const failed = copied.flatMap((c) => ("Err" in c ? [c.Err] : []));
        if (failed.length === 1) toast({ title: "Couldn't copy", detail: failed[0], tone: "failed" });
        else if (failed.length) toast({ title: `Couldn't copy ${failed.length} items`, detail: failed[0], tone: "failed" });
        if (dir !== single && !open.has(dir)) ws.setExpanded([...expanded, dir]);
        refresh();
        },
        (on, target) => springAt(on ? closedAt(target) : null),
      ),
    [refresh, single, open],
  );

  const pageMenu = useContextMenu((event) => {
    if ((event.target as Element).closest(".tree-row")) return null;
    return newEntries(roots[0], startCreate);
  });

  const onKeyDown = (event: React.KeyboardEvent) => {
    const mac = navigator.platform.includes("Mac");
    const trashKey = (event.key === "Backspace" && (mac ? event.metaKey : event.ctrlKey)) || (!mac && event.key === "Delete");
    if (trashKey && selected) {
      event.preventDefault();
      trash(selected);
    }
  };

  const creatingRow = (dir: Path, depth: number): ReactNode =>
    creating && creating.dir === dir ? <NewRow key="creating" depth={depth} folder={creating.folder} onDone={create} onCancel={() => setCreating(null)} /> : null;

  const rendered: ReactNode[] = [];
  if (single) rendered.push(creatingRow(single, 0));
  for (const { depth, entry } of rows) {
    const status = entry.dir ? inside(entry.path) : (changed.get(entry.path) ?? null);
    rendered.push(
      <TreeRow
        key={entry.path}
        entry={entry}
        depth={depth}
        expanded={open.has(entry.path)}
        active={showing === entry.path}
        selected={selected === entry.path}
        lit={!!landing && landing !== single && entry.path.startsWith(landing)}
        status={status}
        root={roots.includes(entry.path)}
        inRepo={snapshots.some((s) => s && entry.path.startsWith(s.root + "/"))}
        onSelect={() => {
          setSelected(entry.path);
          if (entry.dir) toggle(entry.path);
          else ws.openTab({ kind: "file", path: entry.path });
        }}
        onMenu={() => setSelected(entry.path)}
        onCreate={startCreate}
        onTrash={trash}
        onDragStart={(event) => {
          // Out of the window, the drag is macOS's: to Finder or any app.
          let handing = false;
          // Where it would land, kept here too: a state updater may run twice, and a move mustn't.
          let over: Path | null = null;
          const drag = startDrag(event, {
            onMove: (x, y) => {
              if (outside(x, y)) {
                over = null;
                setLanding(null);
                springAt(null);
                if (handing) return;
                handing = true;
                void dragOut([entry.path]).then((began) => {
                  handing = false;
                  if (!began) return;
                  draggedOut = [entry.path];
                  drag?.();
                });
                return;
              }
              const element = document.elementFromPoint(x, y);
              over = element?.closest<HTMLElement>("[data-dir]")?.dataset.dir ?? null;
              setLanding(over);
              const closed = closedAt(element);
              springAt(closed === entry.path ? null : closed);
            },
            onEnd: (_, __, cancelled) => {
              springAt(null);
              setLanding(null);
              if (over && !cancelled) void move(entry.path, over);
            },
          });
        }}
      />,
    );
    if (entry.dir && open.has(entry.path)) rendered.push(creatingRow(entry.path, depth + 1));
  }

  return (
    <ScrollArea className="side-scroll files-tree">
      <div
        ref={list}
        className="tree"
        tabIndex={0}
        data-drop-zone="files"
        data-dir={single ?? undefined}
        data-landing={(!!landing && landing === single) || undefined}
        onKeyDown={onKeyDown}
        onContextMenu={pageMenu.onContextMenu}
      >
        {rendered}
      </div>
      {pageMenu.menu}
    </ScrollArea>
  );
}

function newEntries(dir: Path, start: (dir: Path, folder: boolean) => void): MenuEntry[] {
  return [
    { label: "New file…", icon: "file", onSelect: () => start(dir, false) },
    { label: "New folder…", icon: "folder-plus", onSelect: () => start(dir, true) },
  ];
}

const parentOf = (path: Path) => path.slice(0, path.lastIndexOf("/")) || "/";

interface TreeRowProps {
  entry: Entry;
  depth: number;
  expanded: boolean;
  active: boolean;
  selected: boolean;
  lit: boolean;
  status: string | null;
  root: boolean;
  inRepo: boolean;
  onSelect: () => void;
  onMenu: () => void;
  onCreate: (dir: Path, folder: boolean) => void;
  onTrash: (path: Path) => void;
  onDragStart: (event: React.PointerEvent<HTMLDivElement>) => void;
}

function TreeRow({ entry, depth, expanded, active, selected, lit, status, root, inRepo, onSelect, onMenu, onCreate, onTrash, onDragStart }: TreeRowProps) {
  const mark = status ? changeMark(status) : null;
  const pinned = !entry.dir && ws.filePinned(entry.path);
  const into = entry.dir ? entry.path : parentOf(entry.path);
  const menu = useContextMenu(() => {
    onMenu();
    const entries: MenuEntry[] = [...newEntries(into, onCreate), "separator", openWithItem(entry.path, entry.dir), revealItem(entry.path)];
    if (!entry.dir) {
      entries.push(
        { label: "Open in new window", icon: "external-link", onSelect: () => openDetached({ file: entry.path }) },
        { label: pinned ? "Unpin tab" : "Pin tab", icon: "pin", onSelect: () => ws.togglePinFile(entry.path) },
        ...linkEntries(entry.path, inRepo),
      );
    }
    if (!root) entries.push("separator", { label: `Move to ${TRASH}`, icon: "trash", onSelect: () => onTrash(entry.path) });
    return entries;
  });
  return (
    <>
      <div
        className="tree-row"
        style={{ paddingLeft: 8 + depth * 14 }}
        data-active={active || undefined}
        data-selected={selected || undefined}
        data-lit={lit || undefined}
        data-ignored={entry.ignored || undefined}
        data-drop-zone="files"
        data-dir={into}
        data-closed={entry.dir && !expanded ? entry.path : undefined}
        role="treeitem"
        aria-expanded={entry.dir ? expanded : undefined}
        onClick={onSelect}
        onPointerDown={root ? undefined : onDragStart}
        onContextMenu={(e) => {
          e.stopPropagation();
          menu.onContextMenu(e);
        }}
      >
        {entry.dir ? <Icon name={expanded ? "chevron-down" : "chevron-right"} size={12} className="quiet" /> : <span className="tree-spacer" />}
        {entry.dir ? <Icon name={expanded ? "folder-open" : "folder"} size={14} className="muted" /> : <FileIcon path={entry.path} size={14} />}
        <Line text={entry.name} className="grow" style={mark ? { color: mark[1] } : undefined} />
        {pinned && <Icon name="pin" size={11} className="quiet" />}
        {mark && (entry.dir ? <span className="tree-dot" style={{ background: mark[1] }} /> : <span className="tree-letter" style={{ color: mark[1] }}>{mark[0]}</span>)}
      </div>
      {menu.menu}
    </>
  );
}

/** A file or folder being named where it will be. Enter makes it (a name
 *  that can't be used says why by the field, which stays open); Escape or a
 *  click away drops it. */
function NewRow({ depth, folder, onDone, onCancel }: { depth: number; folder: boolean; onDone: (name: string) => Promise<string | null>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const finish = async (value: string | null) => {
    if (done.current) return;
    if (value == null) {
      done.current = true;
      return onCancel();
    }
    done.current = true;
    const why = await onDone(value);
    if (why == null) return;
    done.current = false;
    const box = input.current?.getBoundingClientRect();
    notice(why, box ? { x: box.left, y: box.bottom + 8 } : undefined);
    input.current?.focus();
  };
  return (
    <div className="tree-row tree-new" style={{ paddingLeft: 8 + depth * 14 }}>
      <span className="tree-spacer" />
      <Icon name={folder ? "folder" : "file"} size={14} className="muted" />
      <input
        ref={input}
        autoFocus
        className="tree-input"
        value={name}
        placeholder={folder ? "Folder name" : "File name"}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") void finish(name);
          if (e.key === "Escape") void finish(null);
        }}
        onBlur={() => !done.current && void finish(null)}
      />
    </div>
  );
}
