// The side panel's Files page (side.rs's files_page): the open tabs above
// the project's tree, split by a handle. Rows show Git's view of each file
// (a letter, or a dot on a folder for what's beneath it); what Git ignores
// fades back. New files and folders are named in place; rows drag onto
// folders to move; Finder's files drop in to be copied; ⌘ ⌫ sends the row
// last clicked to the Trash.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ipc, type Entry, type Path } from "../ipc";
import { confirm, EmptyState, FileIcon, Icon, Line, Resizer, ScrollArea, SectionHeading, splitPath, toast, useContextMenu, type MenuEntry } from "../ui";
import { Tooltip } from "../ui";
import { changeMark, changeWeight, entryStatus, useCurrent, useGit } from "./current";
import { startDrag } from "./drag";
import { onDrop } from "./drops";
import { home } from "./env";
import { linkEntries, openDetached, openWithItem, revealItem, TRASH } from "./menus";
import { tabName } from "./names";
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
  if (!open.length) return tree;
  return (
    <div className="files-split">
      <div className="files-open" style={{ height: split }}>
        <SectionHeading title="Open" count={open.length} />
        <OpenTabs tabs={open} active={view?.active ?? -1} roots={roots} />
        <Resizer label="Resize open tabs" edge="bottom" size={split} min={56} max={600} onResize={setSplit} onReset={() => setSplit(160)} />
      </div>
      <div className="files-project">
        <SectionHeading title="Project" />
        {tree}
      </div>
    </div>
  );
}

/** Every tab but the chat, pinned ones held still above the rest. */
function OpenTabs({ tabs, active, roots }: { tabs: Tab[]; active: number; roots: Path[] }) {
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

function Tree({ roots, expanded, showing }: { roots: Path[]; expanded: Path[]; showing: Path | null }) {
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
  const changed = useMemo(() => {
    const map = new Map<Path, string>();
    for (const s of snapshots) for (const e of s?.entries ?? []) map.set(`${s!.root}/${e.path}`, entryStatus(e));
    return map;
  }, [snapshots]);
  const inside = (folder: Path) => {
    let best: string | null = null;
    for (const [path, status] of changed) {
      if (path.startsWith(folder + "/") && (!best || changeWeight(status) > changeWeight(best))) best = status;
    }
    return best;
  };

  const toggle = (path: Path) => ws.setExpanded(open.has(path) ? expanded.filter((p) => p !== path) : [...expanded, path]);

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

  const create = async (name: string) => {
    const at = creating;
    setCreating(null);
    if (!at || !name.trim()) return;
    try {
      const made = await ipc.createPath(at.dir, name.trim(), at.folder);
      if (!roots.includes(at.dir) || !single) ws.setExpanded([...new Set([...expanded, at.dir])]);
      await refresh();
      setSelected(made);
      if (!at.folder) ws.openTab({ kind: "file", path: made });
    } catch (error) {
      toast({ title: `Couldn't make ${name.trim()}`, detail: String(error), tone: "failed" });
    }
  };
  const startCreate = (dir: Path, folder: boolean) => {
    if (dir !== single && !open.has(dir)) ws.setExpanded([...expanded, dir]);
    setCreating({ dir, folder });
  };
  filesRequests.create = (folder) => startCreate(selectedDir(selected, listings, roots), folder);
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
    const yes = await confirm({
      title: `Move “${name}” to the ${TRASH}?`,
      detail: dir ? `Everything inside goes with it. You can get it back from the ${TRASH}.` : `You can get it back from the ${TRASH}.`,
      action: `Move to ${TRASH}`,
      danger: true,
    });
    if (!yes) return;
    try {
      await ipc.trashPath(path);
      // What was open on it, or inside it, closes.
      for (const t of ws.view()?.tabs ?? []) {
        const p = "path" in t.kind ? (t.kind as { path: Path }).path : null;
        if (p && (p === path || p.startsWith(path + "/"))) await ws.closeTab(t.id, { force: true });
      }
      if (selected === path) setSelected(null);
      refresh();
    } catch (error) {
      toast({ title: `Couldn't move ${name} to the ${TRASH}`, detail: String(error), tone: "failed" });
    }
  };

  const move = async (from: Path, dir: Path) => {
    if (from === dir || parentOf(from) === dir || dir.startsWith(from + "/")) return;
    try {
      const to = await ipc.movePath(from, dir);
      // Tabs follow what moved.
      for (const t of ws.view()?.tabs ?? []) {
        if (t.kind.kind === "file" && (t.kind.path === from || t.kind.path.startsWith(from + "/"))) {
          const moved = to + t.kind.path.slice(from.length);
          await ws.closeTab(t.id, { force: true });
          ws.openTab({ kind: "file", path: moved }, { show: false });
        }
      }
      refresh();
    } catch (error) {
      toast({ title: "Couldn't move it", detail: String(error), tone: "failed" });
    }
  };

  // Finder's files dropped on a folder (or beside a file) are copied in.
  useEffect(
    () =>
      onDrop("files", async (paths, target) => {
        const dir = target.dataset.dir;
        if (!dir) return;
        const copied = await ipc.copyInto(paths, dir).catch((e) => [{ Err: String(e) }]);
        const failed = copied.flatMap((c) => ("Err" in c ? [c.Err] : []));
        if (failed.length === 1) toast({ title: "Couldn't copy", detail: failed[0], tone: "failed" });
        else if (failed.length) toast({ title: `Couldn't copy ${failed.length} items`, detail: failed[0], tone: "failed" });
        if (dir !== single && !open.has(dir)) ws.setExpanded([...expanded, dir]);
        refresh();
      }),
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
    creating && creating.dir === dir ? <NewRow key="creating" depth={depth} folder={creating.folder} onDone={create} /> : null;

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
        onDragStart={(event) =>
          startDrag(event, {
            onMove: (x, y) => {
              const over = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-dir]");
              setLanding(over?.dataset.dir ?? null);
            },
            onEnd: (_, __, cancelled) => {
              setLanding((to) => {
                if (to && !cancelled) move(entry.path, to);
                return null;
              });
            },
          })
        }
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

/** Where the heading's New file goes: into the folder picked, beside the file picked, or the first root. */
function selectedDir(selected: Path | null, listings: Map<Path, Entry[]>, roots: Path[]): Path {
  if (!selected) return roots[0];
  const entry = [...listings.values()].flat().find((e) => e.path === selected);
  if (!entry) return roots.includes(selected) ? selected : roots[0];
  return entry.dir ? entry.path : parentOf(entry.path);
}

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

/** A file or folder being named where it will be. */
function NewRow({ depth, folder, onDone }: { depth: number; folder: boolean; onDone: (name: string) => void }) {
  const [name, setName] = useState("");
  const done = useRef(false);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value);
  };
  return (
    <div className="tree-row tree-new" style={{ paddingLeft: 8 + depth * 14 }}>
      <span className="tree-spacer" />
      <Icon name={folder ? "folder" : "file"} size={14} className="muted" />
      <input
        autoFocus
        className="tree-input"
        value={name}
        placeholder={folder ? "Folder name" : "File name"}
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") finish(name);
          if (e.key === "Escape") finish("");
        }}
        onBlur={() => finish(name)}
      />
    </div>
  );
}
