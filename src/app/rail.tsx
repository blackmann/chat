import { InstallButton, useUpdate } from "../update";
import { RemoteButton } from "../remote";
// Projects down the far left (chrome.rs's rail): Chats first, set apart by a
// rule, then each project as its picture or its initials on a folder of its
// colour, with a mark for unread or working threads. Stale projects fade to
// grey, and fold into one tile once there are more than two. A project drags
// to a new place; a right click renames it, adds folders, picks its icon or
// removes it. The foot says what's going on and holds Settings.
import { convertFileSrc } from "@tauri-apps/api/core";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { confirm, Icon, Popover, Pulse, TextInput, toast, Tooltip, useContextMenu, type MenuEntry } from "../ui";
import { ipc, useProjects, type Hue, type IconSuggestion, type ProjectView } from "../ipc";
import { keysFor, run } from "./commands";
import { setChrome, useChrome } from "./chrome-state";
import { startDrag } from "./drag";
import { home } from "./env";
import { NewProject } from "./new-project";
import { useProjectCard } from "./project-card";
import { RailStatus } from "./rail-status";
import { tilde } from "./tabs";
import { selectProject, useWorkspace } from "./workspace";

/** A project's colour, on either theme: its hue over the theme's base lightness. */
export function hueColor(hue: Hue | null, stale: boolean): string {
  if (!hue || stale) return "var(--muted)";
  const at = (base: number) => `hsl(${hue.h} ${Math.round(hue.s * 100)}% ${Math.round((base + hue.l) * 100)}%)`;
  return `light-dark(${at(0.4)}, ${at(0.62)})`;
}

/** The first letter of each of its first two words, or its first two letters. */
export function initials(name: string): string {
  const words = name.split(/[ \-_]/).filter(Boolean);
  const picked = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? name).slice(0, 2);
  return picked.toUpperCase();
}

export function Rail() {
  const hasInstall = useUpdate().repo != null;
  const projects = useProjects();
  const { project: current } = useWorkspace();
  const [foldOpen, setFoldOpen] = useState(false);
  const [foldToggled, setFoldToggled] = useState(false);
  const [drop, setDrop] = useState<{ from: number; slot: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState({ above: 0, below: 0 });

  // Stale projects fold only once there are more than two of them; the one showing never does.
  const folds = projects.map((p) => p.folded && p.id !== current);
  const foldCount = folds.filter(Boolean).length;
  const folding = foldCount > 2;

  const measure = () => {
    const el = list.current;
    if (!el) return;
    const above = el.scrollTop;
    const below = Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
    setFades((now) => (now.above === above && now.below === below ? now : { above, below }));
  };
  useEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    if (list.current) {
      observer.observe(list.current);
      for (const child of list.current.children) observer.observe(child);
    }
    return () => observer.disconnect();
  }, [projects.length, foldOpen]);

  // One bar marks the project showing, and glides to the next one picked. When
  // its own tile moves instead (a reorder, a fold), it goes along at once.
  const bar = useRef<HTMLSpanElement>(null);
  const barAt = useRef<{ project: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    if (current == null) {
      barAt.current = null;
      el.style.opacity = "0";
      return;
    }
    const tile = list.current?.querySelector<HTMLElement>(".rail-project[data-active]");
    // A project just added may not be listed yet: the bar waits where it was.
    if (!tile) return;
    const was = barAt.current;
    const top = tile.offsetTop;
    if (was?.project === current && was.top === top) return;
    el.style.transition = was && was.project !== current ? "" : "none";
    el.style.transform = `translateY(${top}px)`;
    el.style.opacity = "1";
    barAt.current = { project: current, top };
  });

  const card = useProjectCard(projects);

  // Dragged along the rail, a project shows the gap it would land in.
  const drag = (index: number) => (event: React.PointerEvent<HTMLDivElement>) =>
    startDrag(event, {
      onMove: (_, y) => {
        const items = [...(list.current?.querySelectorAll<HTMLElement>("[data-project-index]") ?? [])];
        let slot: number | null = null;
        for (const el of items) {
          const r = el.getBoundingClientRect();
          if (y >= r.top && y < r.bottom) {
            const i = Number(el.dataset.projectIndex);
            slot = i + (y > r.top + r.height / 2 ? 1 : 0);
          }
        }
        // Chats stays first.
        if (slot != null) setDrop({ from: index, slot: Math.max(1, slot) });
      },
      onEnd: (_, __, cancelled) => {
        setDrop((d) => {
          if (d && !cancelled && d.slot !== d.from && d.slot !== d.from + 1) {
            // Taking the project out shifts the gaps below it up by one.
            ipc.moveProject(projects[d.from].id, d.slot > d.from ? d.slot - 1 : d.slot).catch(() => {});
          }
          return null;
        });
      },
    });

  const tiles = projects.map((p, i) => {
    const still = drop && (drop.slot === drop.from || drop.slot === drop.from + 1);
    const dash = !drop || still || p.path == null ? null : drop.slot === i ? "above" : drop.slot === i + 1 && i + 1 === projects.length ? "below" : null;
    return <ProjectTile key={p.id} project={p} index={i} active={p.id === current} dash={dash} dragging={!!drop} card={card} onDrag={p.path ? drag(i) : undefined} />;
  });

  const shown = tiles.filter((_, i) => !(folding && folds[i]));
  const folded = tiles.filter((_, i) => folding && folds[i]);
  // Chats is its own thing: a rule sets it apart from the projects.
  const chatsAt = projects.findIndex((p) => p.path == null);

  return (
    <div className="rail">
      <div className="rail-list-wrap">
        <div className="rail-list" ref={list} onScroll={measure}>
          <span ref={bar} className="rail-active-bar" />
          {shown.map((tile) => (
            <div key={tile.key} style={{ display: "contents" }}>
              {tile}
              {chatsAt >= 0 && tile.key === String(projects[chatsAt].id) && <div className="rail-rule" />}
            </div>
          ))}
          {folding && (
            <>
              <div className="rail-slot">
                <Tooltip content={`${foldOpen ? "Hide" : "Show"} ${foldCount} inactive projects`}>
                  <button
                    type="button"
                    className="rail-fold"
                    data-open={foldOpen || undefined}
                    onClick={() => {
                      setFoldOpen(!foldOpen);
                      setFoldToggled(true);
                    }}
                  >
                    <Icon name="folder-tree" size={15} />
                    <span className="rail-fold-count">{foldCount > 9 ? "9+" : foldCount}</span>
                  </button>
                </Tooltip>
              </div>
              {(foldOpen || foldToggled) && (
                <div className="rail-folded" data-open={foldOpen || undefined} style={{ ["--rows" as string]: folded.length }}>
                  {folded}
                </div>
              )}
            </>
          )}
          <AddProject />
        </div>
        <div className="rail-fade" data-edge="top" style={{ opacity: Math.min(1, fades.above / 24) }} />
        <div className="rail-fade" data-edge="bottom" style={{ opacity: Math.min(1, fades.below / 24) }} />
      </div>
      {card.card}
      <div className="rail-foot">
        <RailStatus />
        <div className="rail-pill">
          <InstallButton cap="top" />
          <RemoteButton cap={hasInstall ? "middle" : "top"} />
          <div className="rail-pill-rule" />
          <Tooltip content="Settings" keys={keysFor("preferences")} side="right">
            <button type="button" className="rail-button" data-cap="bottom" onClick={() => run("preferences")}>
              <Icon name="settings" size={15} />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

interface TileProps {
  project: ProjectView;
  index: number;
  active: boolean;
  dash: "above" | "below" | null;
  /** A project is being dragged along the rail. */
  dragging: boolean;
  card: ReturnType<typeof useProjectCard>;
  onDrag?: (event: React.PointerEvent<HTMLDivElement>) => void;
}

function ProjectTile({ project: p, index, active, dash, dragging, card, onDrag }: TileProps) {
  const [renaming, setRenaming] = useState<{ x: number; y: number } | null>(null);
  const [icons, setIcons] = useState<IconSuggestion[] | null>(null);
  const tile = useRef<HTMLDivElement>(null);
  const color = hueColor(p.hue, p.stale);
  const unread = p.unread_count;
  // Chats has only a line to say; a project has its card.
  const tip = p.path ? null : `Chats · not tied to a project${unread ? ` · ${unread} unread` : ""}`;

  const menu = useContextMenu(
    (event) => {
      if (!p.path) return null;
      const at = { x: event.clientX, y: event.clientY };
      const entries: MenuEntry[] = [
        { section: p.name },
        { label: "Rename…", icon: "pencil", onSelect: () => setRenaming(at) },
        { label: "Add folder…", icon: "folder-plus", onSelect: () => addFolders(p) },
        "separator",
        { label: "Remove project…", icon: "trash", onSelect: () => removeProject(p) },
        "separator",
        p.icon ? { section: "Icon", action: { label: "Unset", onSelect: () => ipc.setProjectIcon(p.id, null).catch(() => {}) } } : { section: "Icon" },
      ];
      // One picked by hand, from outside what was found, stays on offer.
      if (p.icon && !icons?.some((s) => s.path === p.icon)) {
        entries.push({ label: "Chosen image", detail: p.icon.split("/").pop(), image: convertFileSrc(p.icon_drawn ?? p.icon), checked: true, onSelect: () => {} });
      }
      for (const s of icons ?? []) {
        entries.push({ label: s.kind, detail: shortPath(s.path, p.path), image: convertFileSrc(s.path), checked: p.icon === s.path, onSelect: () => ipc.setProjectIcon(p.id, s.path).catch(() => {}) });
      }
      if (icons == null) entries.push({ label: "Looking for pictures…", disabled: true });
      entries.push({ label: "Choose image…", icon: "folder", onSelect: () => chooseIcon(p) });
      return entries;
    },
    // Live: the pictures show in the menu that was open while they were found.
    { width: 280, live: true },
  );

  // The project's files are looked through for icons as its menu opens.
  useEffect(() => {
    if (!menu.open || icons) return;
    ipc
      .iconSuggestions(p.id)
      .then(setIcons)
      .catch(() => setIcons([]));
  }, [menu.open]);

  const face = p.path == null ? (
    <div className="tile-chats" data-active={active || undefined} style={{ color }}>
      <Icon name="message" size={15} />
    </div>
  ) : p.icon_drawn || p.icon ? (
    <div className="tile-picture" data-active={active || undefined} data-stale={p.stale || undefined} style={{ ["--hue" as string]: color }}>
      <img src={convertFileSrc(p.icon_drawn ?? p.icon!)} alt="" draggable={false} />
    </div>
  ) : (
    <Face name={p.name} color={color} active={active} />
  );

  // One mark: unread threads counted on a pill, orange and breathing while an
  // agent still works there; else an orange breathing dot for one at work, or
  // a blue one for one waiting on you.
  const count = unread > 9 ? "9+" : String(unread);
  const mark =
    unread > 0 ? (
      p.running ? (
        <Pulse color="var(--orange)">
          <span className="tile-badge" data-working>
            {count}
          </span>
        </Pulse>
      ) : (
        <span className="tile-badge">{count}</span>
      )
    ) : p.running ? (
      <Pulse color="var(--orange)" size={8} />
    ) : p.waiting ? (
      <span className="tile-dot" />
    ) : null;
  const badge = mark && (
    <span className="tile-mark" data-chats={p.path == null || undefined} data-dot={(unread === 0) || undefined}>
      {mark}
    </span>
  );

  return (
    <>
      <Tooltip content={tip} side="right">
        <div
          ref={tile}
          className="rail-slot rail-project"
          data-project-index={index}
          data-active={active || undefined}
          role="button"
          aria-label={p.path ? p.name : "Chats"}
          onPointerEnter={(e) => {
            if (p.path && !dragging && !menu.open && !renaming) card.enter(p.id, e.currentTarget);
          }}
          onPointerLeave={card.leave}
          onPointerDown={(e) => {
            card.hide();
            onDrag?.(e);
          }}
          onClick={() => selectProject(p.id)}
          onContextMenu={menu.onContextMenu}
        >
          <div className="rail-tile">
            {face}
            {badge}
          </div>
          {dash && <span className="rail-dash" data-at={dash} />}
        </div>
      </Tooltip>
      {menu.menu}
      <Rename project={p} at={renaming} onClose={() => setRenaming(null)} />
    </>
  );
}

/** A project's initials on a folder of its colour: a tab over a body, squared off where they join. */
function Face({ name, color, active }: { name: string; color: string; active: boolean }) {
  return (
    <div className="face" data-active={active || undefined} style={{ ["--hue" as string]: color }}>
      <span className="face-tab" />
      <span className="face-body">{initials(name)}</span>
    </div>
  );
}

/** The name in a small field by the pointer; Enter keeps it, Escape or a click away doesn't. */
function Rename({ project, at, onClose }: { project: ProjectView; at: { x: number; y: number } | null; onClose: () => void }) {
  const [name, setName] = useState(project.name);
  useEffect(() => {
    if (at) setName(project.name);
  }, [at]);
  const keep = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== project.name) ipc.renameProject(project.id, trimmed).catch(() => {});
    onClose();
  };
  return (
    <Popover open={!!at} anchor={at} onClose={onClose} gap={0} className="rename-popover">
      <TextInput
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") keep();
        }}
        aria-label="Project name"
      />
    </Popover>
  );
}

function shortPath(path: string, root: string | null): string {
  const rel = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : tilde(path, home);
  const parts = rel.split("/");
  let out = parts.pop()!;
  while (parts.length && out.length + parts[parts.length - 1].length < 28) out = `${parts.pop()}/${out}`;
  return parts.length ? `…/${out}` : out;
}

async function addFolders(p: ProjectView) {
  const picked = await pickFiles({ directory: true, multiple: true, title: "Add folder" }).catch(() => null);
  const folders = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (folders.length) ipc.addFolders(p.id, folders).catch((e) => toast({ title: "Couldn't add the folder", detail: String(e), tone: "failed" }));
}

async function chooseIcon(p: ProjectView) {
  const picked = await pickFiles({ multiple: false, title: "Choose image", filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "svg", "ico", "icns", "webp", "gif"] }] }).catch(() => null);
  if (typeof picked === "string") ipc.setProjectIcon(p.id, picked).catch((e) => toast({ title: "Couldn't use that image", detail: String(e), tone: "failed" }));
}

async function removeProject(p: ProjectView) {
  const yes = await confirm({
    title: `Remove “${p.name}”?`,
    detail: "Its folders stay on disk, and its threads are kept: add the folder again to get them back. Agents and terminals running in it are stopped.",
    action: "Remove",
    danger: true,
  });
  if (yes) ipc.removeProject(p.id).catch(() => {});
}

function AddProject() {
  const { newProject } = useChrome();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="rail-slot">
      <Tooltip content="Add project" keys={keysFor("add_project")} side="right" disabled={newProject}>
        <button ref={button} type="button" className="rail-add" data-on={newProject || undefined} aria-label="Add project" onClick={() => setChrome({ newProject: !newProject })}>
          <Icon name="plus" size={14} />
        </button>
      </Tooltip>
      <NewProject anchor={button} />
    </div>
  );
}
