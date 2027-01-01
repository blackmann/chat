// A window of its own (detached.rs): a strip of tabs, files and threads with
// their own composer, under a title bar naming the one showing, with "Move
// to main window". Its URL says what it opened with (`?window=detached&file=…`
// or `&thread=<id>`); more come in from the main window (Open in new window,
// a tab torn off), other windows and Finder. It tells popouts.rs what it
// holds, and closes once it holds nothing. Closing it asks about edits left
// to ⌘ S first.
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { agentGlyph } from "../composer/footer";
import { ipc, isBusy, onWindow, settingsStore, Store, useProjects, useSettings, useStore, useThread, type Path, type PopTab, type ThreadId } from "../ipc";
import { Button, EmptyState, FileIcon, Icon, Overlays, Spinner, splitPath, Tooltip } from "../ui";
import { chatActions } from "./actions";
import { keysFor, provide, run } from "./commands";
import { ChatView } from "./content";
import { startDrag } from "./drag";
import { onDrop } from "./drops";
import { home } from "./env";
import { dragTabOut, moveCursorLines, movedTo, outside } from "./file-events";
import { dropEdits, FileTab, moveEdits, revealInFile, saveAllBuffers } from "./file-tab";
import { here, local, popOut, sameTab } from "./popouts";
import { relative, tilde } from "./tabs";
import { mayClose, params, roots } from "./workspace";

interface Held {
  /** The tab's id for its editor's guard and ⌘ S, kept while it's here. */
  id: number;
  tab: PopTab;
}

let nextId = 1;
const hold = (tab: PopTab): Held => ({ id: nextId++, tab });

function opening(): Held[] {
  const file = params.get("file");
  const thread = params.get("thread");
  if (file) return [hold({ kind: "file", path: file })];
  if (thread) return [hold({ kind: "thread", thread: Number(thread) })];
  return [];
}

const store = new Store<{ tabs: Held[]; active: number }>({ tabs: opening(), active: 0 });
const get = () => store.get();
const report = () => ipc.popoutTabs(get().tabs.map((h) => h.tab)).catch(() => {});

function set(tabs: Held[], active: number) {
  store.set({ tabs, active: Math.max(0, Math.min(active, tabs.length - 1)) });
  void report();
  // Emptied, the window goes.
  if (!tabs.length) void getCurrentWindow().destroy().catch(() => {});
}

/** Show `tab`, adding it at the end if it isn't here. */
function show(tab: PopTab) {
  const { tabs } = get();
  const at = tabs.findIndex((h) => sameTab(h.tab, tab));
  if (at >= 0) set(tabs, at);
  else set([...tabs, hold(tab)], tabs.length);
}

/** Take `tab` out, a file's edits written or asked about first unless `ask` is off. Says whether it went. */
async function remove(tab: PopTab, ask = true): Promise<boolean> {
  const held = get().tabs.find((h) => sameTab(h.tab, tab));
  if (!held) return true;
  if (ask && held.tab.kind === "file" && !(await mayClose(held.id))) return false;
  const { tabs, active } = get();
  const i = tabs.indexOf(held);
  if (i < 0) return true;
  const rest = tabs.filter((h) => h !== held);
  // The one before it shows, as take_from_popout had it.
  set(rest, active > i || active >= rest.length ? active - 1 : active);
  return true;
}

const activeHeld = () => get().tabs[get().active] ?? null;

function step(by: number) {
  const { tabs, active } = get();
  if (tabs.length) set(tabs, (((active + by) % tabs.length) + tabs.length) % tabs.length);
}

/** Back into the main window: a file in a tab beside the chat, a thread in its chat. */
async function attach(tab: PopTab) {
  const held = get().tabs.find((h) => sameTab(h.tab, tab));
  if (!held || (tab.kind === "file" && !(await mayClose(held.id)))) return;
  // Asked for before it leaves: the window goes with its last tab, and its asks with it.
  await ipc.popoutAttach(tab).catch(() => {});
  await remove(tab, false);
}

/** ⌘ N here: a new thread in a tab of this window (`into`); ⌘ ⇧ N: in a window of its own. Both in the project the main window shows. */
async function newThread(into: string | null) {
  try {
    const thread = await ipc.freshThread(null);
    if (into) show({ kind: "thread", thread });
    await ipc.popoutShow({ kind: "thread", thread }, into);
  } catch {
    // No project to start one in.
  }
}

/** Edits left to ⌘ S are asked about, a file at a time, before the window goes; Cancel keeps it. */
async function mayCloseWindow(): Promise<boolean> {
  for (const held of get().tabs) {
    if (held.tab.kind === "file" && !(await mayClose(held.id))) return false;
  }
  return true;
}

/** Files the Files page trashed or moved (file-events.ts): their tabs go, or follow, edits and all. */
function followFiles(): Array<Promise<() => void>> {
  const under = (path: Path, dir: Path) => path === dir || path.startsWith(dir + "/");
  return [
    listen<{ path: Path }>("files_trashed", ({ payload }) => {
      const gone = get().tabs.filter((h) => h.tab.kind === "file" && under(h.tab.path, payload.path));
      if (!gone.length) return;
      // Dropped first, so nothing writes them back.
      dropEdits(payload.path);
      for (const held of gone) void remove(held.tab, false);
    }),
    listen<{ from: Path; to: Path }>("files_moved", ({ payload }) => {
      let moved = false;
      const tabs = get().tabs.map((h) => {
        const to = h.tab.kind === "file" ? movedTo(h.tab.path, payload.from, payload.to) : null;
        if (to == null) return h;
        moved = true;
        return { ...h, tab: { kind: "file" as const, path: to } };
      });
      if (!moved) return;
      moveEdits(payload.from, payload.to);
      moveCursorLines(payload.from, payload.to);
      set(tabs, get().active);
      if ((settingsStore.get()?.save_mode ?? "focus_change") !== "manual") void saveAllBuffers(payload.to);
    }),
  ];
}

export function Detached() {
  const { tabs, active } = useStore(store);
  const current = tabs[active] ?? null;

  useEffect(() => {
    void report();
    const label = here();
    // A link in a thread here to a file this window holds shows that tab.
    local.showFile = (path, lines) => {
      if (!get().tabs.some((h) => h.tab.kind === "file" && h.tab.path === path)) return false;
      show({ kind: "file", path });
      if (lines) revealInFile(path, lines);
      return true;
    };
    const stops = [
      () => (local.showFile = null),
      onWindow("popout_add", show),
      // It went to another window, which asked about its edits already.
      onWindow("popout_take", (tab) => void remove(tab, false)),
      // Files from Finder open in tabs here.
      onDrop("popout", (paths) => {
        for (const path of paths) void ipc.popoutShow({ kind: "file", path }, label).then(() => show({ kind: "file", path }), () => {});
      }),
      provide("close_tab", () => {
        const held = activeHeld();
        if (held) void remove(held.tab);
      }),
      provide("save", () => {
        const held = activeHeld();
        return held?.tab.kind === "file" ? run(`save:${held.id}`) : false;
      }),
      provide("next_tab", () => step(1)),
      provide("previous_tab", () => step(-1)),
      provide("new_thread", () => void newThread(label)),
      provide("new_window", () => void newThread(null)),
    ];
    const listening = [
      ...followFiles(),
      getCurrentWindow().onCloseRequested(async (event) => {
        if (!(await mayCloseWindow())) event.preventDefault();
      }),
    ];
    return () => {
      stops.forEach((stop) => stop());
      listening.forEach((l) => l.then((stop) => stop()).catch(() => {}));
    };
  }, []);

  return (
    <div className="app detached" data-drop-zone="popout">
      <div className="titlebar detached-titlebar" data-tauri-drag-region="deep">
        {current ? <Title tab={current.tab} /> : <span className="detached-title grow">Chat</span>}
        {current && (
          <Button
            variant="ghost"
            size="xs"
            tooltip={current.tab.kind === "file" ? "Show it in a tab beside the chat again" : "Show this thread in the main window's chat"}
            onClick={() => void attach(current.tab)}
          >
            Move to main window
          </Button>
        )}
      </div>
      <div className="popout-strip" role="tablist">
        {tabs.map((held, i) => (
          <PopTabButton key={held.id} held={held} index={i} active={i === active} several={tabs.length > 1} />
        ))}
      </div>
      <div className="detached-body">
        <div className="sheet">
          {tabs.length ? (
            tabs.map((held, i) => (
              <div key={held.id} className="pane" hidden={i !== active} data-kind={held.tab.kind}>
                {held.tab.kind === "file" ? <FileTab tabId={held.id} path={held.tab.path} active={i === active} /> : <DetachedThread thread={held.tab.thread} active={i === active} />}
              </div>
            ))
          ) : (
            <EmptyState icon="sparkle" title="Nothing to show" />
          )}
        </div>
      </div>
      <Overlays />
    </div>
  );
}

/** A tab's name and what tells it apart: a file's folder, a thread's project. */
function useName(tab: PopTab): [name: string, detail: string] {
  const projects = useProjects();
  const view = useThread(tab.kind === "thread" ? tab.thread : null);
  if (tab.kind === "file") return splitPath(relative(tab.path, projects.flatMap(roots), home)) as [string, string];
  if (!view) return ["Thread", ""];
  return [view.meta.title || "Thread", projects.find((p) => p.id === view.meta.project)?.name ?? ""];
}

function Title({ tab }: { tab: PopTab }) {
  const [name] = useName(tab);
  // The window's own title names it too, for the Window menu and Mission Control.
  useEffect(() => {
    void getCurrentWindow().setTitle(name).catch(() => {});
  }, [name]);
  return <span className="detached-title detached-name grow">{name}</span>;
}

function PopTabButton({ held, index, active, several }: { held: Held; index: number; active: boolean; several: boolean }) {
  const { tab } = held;
  const [name, detail] = useName(tab);
  const view = useThread(tab.kind === "thread" ? tab.thread : null);
  const settings = useSettings();
  const busy = !!view && isBusy(view.meta.state);
  const tip = tab.kind === "file" ? tilde(tab.path, home) : detail ? `${name} · ${detail}` : name;
  const mark = busy ? (
    <Spinner size={13} />
  ) : tab.kind === "file" ? (
    <FileIcon path={tab.path} size={13} />
  ) : (
    <Icon name={view ? agentGlyph(settings?.agents[view.meta.agent]) : "subagent"} size={13} className="popout-tab-glyph" />
  );

  // A file's tab dragged out of the window drags as the file (to Finder, an
  // app, another window); let go on nothing, it opens in a window of its own
  // there. A window's only tab stays.
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (tab.kind !== "file" || (event.target as Element).closest(".popout-tab-close")) return;
    const path = tab.path;
    const tear = async (at: [number, number]) => {
      if (!(await remove(tab))) return;
      // Known to have left here before it's shown anywhere.
      await report();
      await popOut(tab, { at });
    };
    let handing = false;
    const drag = startDrag(event, {
      onMove: (x, y) => {
        if (handing || !outside(x, y)) return;
        handing = true;
        void dragTabOut(path, several ? (at) => void tear(at) : null).then((began) => {
          handing = false;
          if (began) drag?.();
        });
      },
      // Where macOS couldn't take the drag.
      onEnd: (x, y, cancelled) => {
        if (!cancelled && several && outside(x, y)) void tear([screenX + x, screenY + y]);
      },
    });
  };

  return (
    <Tooltip content={tip}>
      <div
        role="tab"
        aria-selected={active}
        className="popout-tab"
        data-active={active || undefined}
        onPointerDown={onPointerDown}
        onClick={() => set(get().tabs, index)}
        onAuxClick={(e: MouseEvent) => {
          if (e.button === 1) void remove(tab);
        }}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      >
        {mark}
        <span className="tab-label">{name}</span>
        {detail && <span className="tab-detail">{detail}</span>}
        <Tooltip content="Close tab" keys={keysFor("close_tab")}>
          <span
            className="popout-tab-close"
            role="button"
            aria-label="Close tab"
            onClick={(e) => {
              e.stopPropagation();
              void remove(tab);
            }}
          >
            <Icon name="x" size={12} />
          </span>
        </Tooltip>
      </div>
    </Tooltip>
  );
}

function DetachedThread({ thread, active }: { thread: ThreadId; active: boolean }) {
  const view = useThread(thread);
  const seen = useRef(false);
  const [gone, setGone] = useState(false);
  // Showing here, the thread is read, and its agent starts.
  useEffect(() => {
    if (active) ipc.showThread(thread).catch(() => {});
  }, [thread, active]);
  useEffect(() => {
    if (view) seen.current = true;
    else if (seen.current) setGone(true);
  }, [view]);
  if (gone && !view) return <EmptyState icon="message" title="Thread not found" detail="It was deleted." />;
  if (!view) return null;
  return <ChatView threadId={thread} active={active} actions={chatActions} escInterrupts />;
}
