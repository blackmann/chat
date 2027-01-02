import { Dashboard as UsageDashboard } from "../dashboard";
import { registerEditsSaver } from "../update";
import { saveAllBuffers } from "./file-tab";

// Before the in-app update restarts Chat, held file edits are written.
registerEditsSaver(saveAllBuffers);
// The window: the title bar over the rail and the workspace (workspace.rs's
// render), the threads panel and the inspector folding either side of a
// curved sheet that holds the tabs' content. Starts the window's services
// (layers, keys, drops) and answers the backend's window events.
import { useEffect, useRef, useState } from "react";
import { boot, on, onWindow, projectsStore, useSettings, type Bootstrap, type Opened } from "../ipc";
import { EmptyState, Overlays, Resizer } from "../ui";
import { runMenu } from "./commands";
import { LspFloating } from "../lsp";
import { dropIntoComposer, setComposerDragOver } from "../composer";
import { onDrop } from "./drops";
import { ShellLauncher } from "./launcher";
import { startNavigation } from "./navigation";
import { home } from "./env";
import { relative } from "./tabs";
import { isMac } from "../ui";
import { Content } from "./content";
import { useCurrent } from "./current";
import { Detached } from "./detached";
import { perform } from "./actions";
import { attached, followPopouts, popOut } from "./popouts";
import { startDrops } from "./drops";
import { initEnv } from "./env";
import { startKeys } from "./keys";
import { startLayers } from "./layers";
import { startBrowser } from "../browser";
import { Rail } from "./rail";
import { SidePanel } from "./side-panel";
import { ThreadsPanel } from "./threads-panel";
import { TitleBar } from "./title-bar";
import { useLayout } from "./use-layout";
import * as ws from "./workspace";
import "./app.css";

export function App() {
  const [booted, setBooted] = useState<Bootstrap | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    // The window paints its own ground: pages can show through it (layers.rs).
    document.documentElement.dataset.layered = "";
    document.documentElement.dataset.platform = isMac ? "mac" : "other";
    const stops = [
      startLayers(),
      startBrowser(),
      startKeys(),
      startDrops(),
      startNavigation(),
      // Finder's files dropped on the chat go into its composer as chips.
      onDrop(
        "chat",
        (paths) => {
          const thread = ws.currentThread();
          if (thread != null) dropIntoComposer(thread, paths);
        },
        (on) => {
          const thread = ws.currentThread();
          if (thread != null) setComposerDragOver(thread, on);
        },
      ),
    ];
    Promise.all([boot(), initEnv()])
      .then(async ([b]) => {
        if (!ws.isDetached) {
          if (b.place) await ws.selectProject(b.place.project, { thread: b.place.thread, history: false });
          else if (b.projects[0]) await ws.selectProject(b.projects[0].id, { history: false });
          opened(b.opened);
        }
        setBooted(b);
      })
      .catch((e) => setFailed(String(e)));
    if (!ws.isDetached) {
      stops.push(
        onWindow("menu", ({ action }) => runMenu(action)),
        on("open_paths", opened),
        onWindow("notify_clicked", ({ project, thread }) => ws.goToThread(project, thread)),
        onWindow("popout_attach", attached),
        onWindow("popout_open", (ask) => void perform(ask)),
        followPopouts(),
      );
    } else stops.push(onWindow("menu", ({ action }) => runMenu(action)));
    return () => stops.forEach((stop) => stop());
  }, []);

  useFonts();

  if (failed) return <EmptyState icon="triangle-alert" title="Chat couldn't start" detail={failed} />;
  if (!booted) return <div className="app" />;
  return ws.isDetached ? <Detached /> : <Main />;
}

/** Folders and files opened with the app: folders show as projects, files in
 *  windows of their own (main.rs); settings.json from Settings in a tab here. */
function opened(list: Opened[]) {
  for (const o of list) {
    if (o.kind === "project") ws.selectProject(o.project);
    else if (o.kind === "file") void popOut({ kind: "file", path: o.path });
    else ws.openTab({ kind: "file", path: o.path });
  }
}

/** The settings' fonts and sizes, as the theme's variables. */
function useFonts() {
  const settings = useSettings();
  useEffect(() => {
    const root = document.documentElement.style;
    const set = (name: string, value: string | number | null | undefined, unit = "") => (value == null || value === "" ? root.removeProperty(name) : root.setProperty(name, `${value}${unit}`));
    set("--ui-font", settings?.ui_font ? `"${settings.ui_font}", system-ui, sans-serif` : null);
    set("--ui-size", settings?.ui_font_size, "px");
    set("--ui-weight", settings?.ui_font_weight);
    set("--mono-font", settings?.mono_font ? `"${settings.mono_font}", Menlo, monospace` : null);
    set("--mono-size", settings?.mono_font_size, "px");
    set("--mono-weight", settings?.mono_font_weight);
    set("--editor-font", settings?.editor_font ? `"${settings.editor_font}", var(--mono-font)` : null);
    set("--editor-size", settings?.editor_font_size, "px");
    set("--terminal-font", settings?.terminal_font ? `"${settings.terminal_font}", var(--mono-font)` : null);
    set("--terminal-size", settings?.terminal_font_size, "px");
    // Tab stops for code drawn as text (Markdown blocks, search rows, hover cards).
    set("--tab-width", settings?.tab_width);
  }, [settings]);
}

function Main() {
  const root = useRef<HTMLDivElement>(null);
  const { ws: state, tab, view } = useCurrent();
  useLayout(root, {
    threadsOpen: state.threadsOpen,
    sideOpen: state.sideOpen,
    widths: state.widths,
    chat: tab?.kind.kind === "chat",
    tabbed: (view?.tabs.length ?? 1) > 1,
    dashboard: state.dashboard,
  });
  return (
    <div className="app" ref={root} data-chat={tab?.kind.kind === "chat" || undefined}>
      <TitleBar />
      <div className="app-body">
        <Rail />
        <div className="app-main">{state.dashboard ? <Dashboard /> : <Body />}</div>
      </div>
      <Overlays />
      <LspFloating relative={(p) => relative(p, ws.roots(ws.currentProject()), home)} />
      <ShellLauncher />
    </div>
  );
}

/** The panels either side of the sheet; each slides and fades as it folds. */
function Body() {
  const { ws: state, project } = useCurrent();
  const [widths, setWidths] = useState(state.widths);
  useEffect(() => setWidths(state.widths), [state.widths]);
  const resize = (index: 0 | 1, size: number) => {
    const next: [number, number] = index === 0 ? [size, widths[1]] : [widths[0], size];
    setWidths(next);
    ws.setWidths(next);
  };
  return (
    <div className="workspace">
      <div className="panel" data-edge="left">
        <div className="panel-inner">
          <ThreadsPanel />
        </div>
        <div className="panel-resizer">
          <Resizer label="Resize threads" edge="right" size={widths[0]} min={200} max={400} onResize={(s) => resize(0, s)} onReset={() => resize(0, 260)} />
        </div>
      </div>
      <div className="sheet">{project ? <Content /> : <NoProject />}</div>
      <div className="panel" data-edge="right">
        <div className="panel-inner">
          <SidePanel />
        </div>
        <div className="panel-resizer">
          <Resizer label="Resize side panel" edge="left" size={widths[1]} min={240} max={480} onResize={(s) => resize(1, s)} onReset={() => resize(1, 288)} />
        </div>
      </div>
    </div>
  );
}

function NoProject() {
  return projectsStore.get().length ? null : <EmptyState icon="folder-plus" title="No projects yet" detail="Add a folder from the rail to start." />;
}

/** The usage dashboard's sheet, from the rail to the rim ("✦ Chat" toggles it). */
function Dashboard() {
  return (
    <div className="dashboard">
      <UsageDashboard />
    </div>
  );
}
