// The tabs, in the title (chrome.rs's tabs_view): the chat under its
// thread's name, always in reach, then the others, which scroll with fades
// at the ends when there are more than fit. On its own the chat is simply
// the title. The icon turns into the close button under the pointer; a
// middle click closes, a right click has the tab's menu, and a tab drags
// along its run (pinned or not). Files dropped on the strip open in tabs.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button, FileIcon, Icon, MenuPopover, Tooltip, useContextMenu, type MenuEntry } from "../ui";
import { openBrowser, usePages } from "../browser";
import { keysFor } from "./commands";
import { useChrome } from "./chrome-state";
import { useCurrent, useGit } from "./current";
import { startDrag } from "./drag";
import { onDrop } from "./drops";
import { home, useMissing } from "./env";
import { dragTabOut, outside } from "./file-events";
import { linkEntries, openDetached, openWithItem } from "./menus";
import { staleReason, tabName, tabTip } from "./names";
import { popOutTab, takeFiles } from "./popouts";
import { fixed, folderName, tabGlyph, type Tab } from "./tabs";
import * as ws from "./workspace";

const FADE = 28;

export function TabStrip() {
  const { view, project, roots, threads, thread } = useCurrent();
  // Pages' titles name their tabs.
  usePages();
  const missing = useMissing();
  const snapshots = useGit(roots);
  const scroller = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ before: 0, after: 0 });
  const terminalButton = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const { terminalAsk } = useChrome();

  const tabs = view?.tabs ?? [];
  const several = tabs.length > 1;
  const ctx = { roots, threads, meta: thread?.meta ?? null, blocks: thread?.blocks ?? null, project: project?.id ?? null };
  const names = tabs.map((t) => tabName(t.kind, ctx)[0]);
  const gitCurrent = (path: string, staged: boolean) => {
    const s = snapshots.find((s) => s && path.startsWith(s.root + "/"));
    if (!s) return null;
    const rel = path.slice(s.root.length + 1);
    return s.entries.some((e) => e.path === rel && (staged ? e.index !== " " && e.index !== "?" : e.worktree !== " "));
  };

  const measure = () => {
    const el = scroller.current;
    const before = el ? el.scrollLeft : 0;
    const after = el ? Math.max(0, el.scrollWidth - el.clientWidth - el.scrollLeft) : 0;
    setEnds((now) => (now.before === before && now.after === after ? now : { before, after }));
  };
  useLayoutEffect(() => {
    measure();
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [tabs.length, several]);

  // The tab showing scrolls into view, and stays there as the strip narrows (the side panel opening).
  useEffect(() => {
    const el = scroller.current;
    const reveal = () => el?.querySelector<HTMLElement>(`[data-tab-id="${view?.active}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    if (!el) return;
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth < width) reveal();
      width = el.clientWidth;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [view?.active, tabs.length]);

  // Files dropped on the strip open in tabs.
  useEffect(
    () =>
      onDrop("tabs", takeFiles),
    [],
  );

  // A terminal: straight away with one folder, otherwise asking which.
  const openTerminal = () => {
    if (roots.length < 2) {
      ws.openTab({ kind: "terminal", cwd: roots[0] ?? home ?? "/" });
      return;
    }
    setPicking((open) => !open);
  };
  const firstAsk = useRef(terminalAsk);
  useEffect(() => {
    if (terminalAsk !== firstAsk.current) openTerminal();
  }, [terminalAsk]);

  const open = new Set(tabs.filter((t) => t.kind.kind === "terminal").map((t) => (t.kind as { cwd: string }).cwd));
  const folderEntries: MenuEntry[] = [
    { section: "Open terminal in" },
    ...roots.map((root) => ({ label: folderName(root), icon: "folder" as const, detail: open.has(root) ? "running" : undefined, onSelect: () => ws.openTab({ kind: "terminal", cwd: root }) })),
  ];

  const rendered = tabs.map((tab, index) => {
    const [name, detail] = tabName(tab.kind, ctx);
    const duplicate = names.filter((n) => n === name).length > 1;
    const stale = staleReason(tab.kind, { missing, meta: thread?.meta ?? null, gitCurrent });
    const tip = tabTip(tab.kind, ctx) + (stale ? "\nOut of date — open it to see why" : "");
    const isChat = tab.kind.kind === "chat";
    const label = isChat ? thread?.meta.title || threads?.find((t) => t.id === view?.thread)?.title || "Chat" : name;
    return (
      <TabButton
        key={tab.id}
        tab={tab}
        index={index}
        active={view?.active === tab.id}
        several={several}
        label={label}
        detail={duplicate ? detail : ""}
        tip={tip}
        stale={!!stale}
        others={tabs.some((t) => t.id !== tab.id && !fixed(t))}
        inRepo={tab.kind.kind !== "chat" && "path" in tab.kind && snapshots.some((s) => s && (tab.kind as { path: string }).path.startsWith(s.root + "/"))}
        missing={"path" in tab.kind && missing.has((tab.kind as { path: string }).path)}
        project={project?.id ?? null}
        scroller={scroller}
      />
    );
  });

  return (
    <div className="tab-strip" data-drop-zone="tabs">
      {rendered[0]}
      <div className="tab-scroll-wrap">
        {several && (
          <div className="tab-scroll" ref={scroller} onScroll={measure} role="tablist">
            {rendered.slice(1)}
          </div>
        )}
        <div className="tab-fade" data-edge="left" style={{ opacity: Math.min(1, ends.before / FADE) }} />
        <div className="tab-fade" data-edge="right" style={{ opacity: Math.min(1, ends.after / FADE) }} />
      </div>
      <Button ref={terminalButton} variant="ghost" size="md" icon="terminal" tooltip={picking ? undefined : "Terminal"} keys={keysFor("open_terminal")} selected={picking} onClick={openTerminal} />
      <MenuPopover open={picking} anchor={terminalButton.current} entries={folderEntries} width={240} align="end" onClose={() => setPicking(false)} />
      <Button variant="ghost" size="md" icon="globe" tooltip="Browser" keys={keysFor("open_browser")} onClick={() => void openBrowser()} />
    </div>
  );
}

/** A tab's right-click menu, in the strip and the Files page's list. */
export function tabMenuEntries(tab: Tab, { others, inRepo, missing }: { others: boolean; inRepo: boolean; missing: boolean }): MenuEntry[] {
  const kind = tab.kind;
  const entries: MenuEntry[] = [];
  if (kind.kind === "diff" || kind.kind === "git_diff") {
    entries.push({ label: "View file", icon: "file-code", disabled: missing, onSelect: () => ws.openTab({ kind: "file", path: kind.path }) });
  }
  if ((kind.kind === "file" || kind.kind === "diff" || kind.kind === "git_diff") && !missing) {
    entries.push(openWithItem(kind.path, false), ...linkEntries(kind.path, inRepo));
  }
  if (kind.kind === "file") entries.push({ label: "Open in new window", icon: "external-link", onSelect: () => openDetached({ file: kind.path }) });
  if (kind.kind === "thread") entries.push({ label: "Open in new window", icon: "external-link", onSelect: () => void popOutTab(kind) });
  if (kind.kind === "terminal" || kind.kind === "browser" || kind.kind === "file") {
    entries.push({ label: tab.pinned ? "Unpin" : "Pin", icon: "pin", onSelect: () => ws.togglePin(tab.id) });
  }
  if (entries.length) entries.push("separator");
  entries.push({ label: "Close others", icon: "x", disabled: !others, onSelect: () => ws.closeOthers(tab.id) });
  return entries;
}

interface TabProps {
  tab: Tab;
  index: number;
  active: boolean;
  several: boolean;
  label: string;
  detail: string;
  tip: string;
  stale: boolean;
  others: boolean;
  inRepo: boolean;
  missing: boolean;
  project: number | null;
  scroller: React.RefObject<HTMLDivElement | null>;
}

function TabButton({ tab, index, active, several, label, detail, tip, stale, others, inRepo, missing, scroller }: TabProps) {
  const isChat = tab.kind.kind === "chat";
  const pinned = fixed(tab);
  const kind = tab.kind;

  const menu = useContextMenu(() => tabMenuEntries(tab, { others, inRepo, missing }));

  // Dragged along the strip, it takes the place of whichever tab it's over.
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isChat || (event.target as Element).closest(".tab-close")) return;
    let handing = false;
    const drag = startDrag(event, {
      ghost: false,
      onMove: (x, y) => {
        // Out of the window, a file's tab drags as the file: to Finder, an app
        // or another window; let go on nothing, it's torn off there.
        if (kind.kind === "file" && outside(x, y)) {
          if (handing) return;
          handing = true;
          void dragTabOut(kind.path, (at) => void popOutTab(kind, at)).then((began) => {
            handing = false;
            if (began) drag?.();
          });
          return;
        }
        const row = scroller.current;
        if (!row) return;
        const items = [...row.querySelectorAll<HTMLElement>("[data-tab-id]")];
        const over = items.findIndex((el) => {
          const r = el.getBoundingClientRect();
          return x >= r.left && x < r.right;
        });
        // Indexes in the strip count the chat, which isn't in the scroller.
        if (over >= 0 && over + 1 !== index) ws.moveTab(tab.id, over + 1);
      },
      // Where macOS couldn't take the drag, the tab let go outside still opens in a window of its own there.
      onEnd: (x, y, cancelled) => {
        if (cancelled || kind.kind !== "file" || !outside(x, y)) return;
        void popOutTab(kind, [screenX + x, screenY + y]);
      },
    });
  };

  const mark: ReactNode =
    kind.kind === "file" ? (
      <FileIcon path={kind.path} size={13} />
    ) : (
      <Icon name={tabGlyph(kind)} size={13} className={kind.kind === "diff" || kind.kind === "git_diff" || kind.kind === "commit_diff" ? "tab-mark-amber" : "tab-mark"} />
    );

  return (
    <>
      <Tooltip content={tip}>
        <div
          role="tab"
          aria-selected={active}
          data-tab-id={tab.id}
          className="tab"
          data-chat={isChat || undefined}
          data-several={several || undefined}
          data-active={active || undefined}
          data-stale={stale || undefined}
          onPointerDown={onPointerDown}
          onClick={() => ws.activate(tab.id)}
          onAuxClick={(e: MouseEvent) => {
            if (e.button === 1) ws.closeTab(tab.id);
          }}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onContextMenu={menu.onContextMenu}
        >
          {(several || !isChat) && (
            <span className="tab-icon" data-pinned={pinned || undefined}>
              <span className="tab-mark-box">{mark}</span>
              {!pinned && (
                <Tooltip content="Close tab" keys={keysFor("close_tab")}>
                  <span
                    className="tab-close"
                    role="button"
                    aria-label="Close tab"
                    onClick={(e) => {
                      e.stopPropagation();
                      ws.closeTab(tab.id);
                    }}
                  >
                    <Icon name="x" size={12} />
                  </span>
                </Tooltip>
              )}
            </span>
          )}
          <span className="tab-label">{label}</span>
          {detail && <span className="tab-detail">{detail}</span>}
          {pinned && !isChat && <Icon name="pin" size={10} className="tab-pin" />}
        </div>
      </Tooltip>
      {menu.menu}
    </>
  );
}
