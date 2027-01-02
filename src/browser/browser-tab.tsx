// A browser tab (browser.rs's BrowserView): the toolbar (back, forward,
// reload or stop, the address, "N in chat", the screen size, annotating),
// then the page. The page is a webview of its own under this interface: the
// pane here is a hole it shows through (data-hole), laid where the backend
// says (a preset's screen is edged and centred). A canvas brings its own bar.
// A blank tab offers the project's canvases and the dev servers running in it.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useCurrent } from "../app/current";
import * as ws from "../app/workspace";
import { Button, EmptyState, Icon, IconToggle, MenuPopover, TextInput, type IconName, type MenuEntry } from "../ui";
import { canvasGlyph, stopServer, usePoll, type CanvasEntry, type ServerEntry } from "./context";
import { fetchPage, loadPresets, usePage, type Device, type Layout, type Preset, type Rect, type Viewport } from "./store";
import { openCanvas } from "./wiring";
import "./browser.css";

const deviceGlyph = (d: Device | null): IconName => (d === "desktop" ? "laptop" : d ? "smartphone" : "columns");
const HEADINGS: Record<Device, string> = { desktop: "Desktop", tablet: "Tablet", phone: "Phone" };

export function BrowserTab({ id }: { id: number }) {
  const view = usePage(id);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    fetchPage(id);
    const t = window.setTimeout(() => setAsked(true), 1500);
    return () => window.clearTimeout(t);
  }, [id]);

  if (!view) return <EmptyState icon="globe" title="Browser" detail={asked ? "This page has closed." : "Opening…"} />;
  if (view.error) return <EmptyState icon="globe" title="Could not open the page" detail={view.error} />;
  const blank = view.url === "about:blank";
  return (
    <div className="browser-tab">
      {!view.canvas && <Toolbar id={id} />}
      {blank ? <StartPage id={id} /> : <PagePane id={id} viewport={view.viewport} canvas={!!view.canvas} />}
    </div>
  );
}

function Toolbar({ id }: { id: number }) {
  const view = usePage(id)!;
  const [address, setAddress] = useState(view.url === "about:blank" ? "" : view.url);
  const [editing, setEditing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const sizes = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);
  const [presets, setPresets] = useState<Preset[]>([]);
  useEffect(() => void loadPresets().then(setPresets), []);
  // Not while it's being typed in.
  useEffect(() => {
    if (!editing) setAddress(view.url === "about:blank" ? "" : view.url);
  }, [view.url, editing]);
  // A blank tab starts with the keys in its address.
  useEffect(() => {
    if (view.url === "about:blank") field.current?.focus();
  }, [id]);

  const blank = view.url === "about:blank";
  const act = (action: string) => invoke("page_action", { id, action }).catch(() => {});
  const go = () => {
    invoke<string>("page_navigate", { id, input: address })
      .then((url) => setAddress(url === "about:blank" ? "" : url))
      .catch(() => {});
    field.current?.blur();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      go();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setAddress(view.url === "about:blank" ? "" : view.url);
      field.current?.blur();
    }
  };

  const setViewport = (viewport: Viewport) => invoke("page_set_viewport", { id, viewport }).catch(() => {});
  const entries = (): MenuEntry[] => {
    const v = view.viewport;
    const out: MenuEntry[] = [{ label: "Fit to pane", icon: "columns", checked: v.preset == null, onSelect: () => setViewport({ preset: null, rotated: false }) }];
    let heading: Device | null = null;
    presets.forEach((p, i) => {
      if (p.device !== heading) {
        heading = p.device;
        out.push("separator", { section: HEADINGS[p.device] });
      }
      // A new screen is held as it usually is.
      const rotated = v.preset === i && v.rotated;
      const [w, h] = rotated ? [p.height, p.width] : [p.width, p.height];
      out.push({ label: p.name, icon: deviceGlyph(p.device), detail: `${w}×${h}`, checked: v.preset === i, onSelect: () => setViewport({ preset: i, rotated: false }) });
    });
    if (v.preset != null) out.push("separator", { label: "Rotate", icon: "rotate-ccw", checked: v.rotated, onSelect: () => setViewport({ ...v, rotated: !v.rotated }) });
    return out;
  };

  return (
    <div className="browser-toolbar" data-blank={blank || undefined}>
      <Button variant="ghost" size="md" icon="arrow-left" tooltip="Back" disabled={blank} onClick={() => act("back")} />
      <Button variant="ghost" size="md" icon="arrow-right" tooltip="Forward" disabled={blank} onClick={() => act("forward")} />
      <Button variant="ghost" size="md" disabled={blank} icon={view.loading ? "x" : "rotate-ccw"} tooltip={view.loading ? "Stop" : "Reload"} onClick={() => act(view.loading ? "stop" : "reload")} />
      <div className="browser-address">
        <Icon name={blank || editing ? "search" : "globe"} size={13} className="browser-address-icon" />
        <TextInput
          ref={field}
          size="sm"
          value={address}
          placeholder="Search or enter an address"
          onChange={(e) => setAddress(e.target.value)}
          onFocus={(e) => {
            setEditing(true);
            e.target.select();
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={onKey}
        />
      </div>
      {view.notes > 0 && (
        <Button
          variant="ghost"
          size="md"
          icon="message"
          tooltip="Go to the message"
          onClick={() => {
            ws.openTab({ kind: "chat" });
            ws.focusComposer();
          }}
        >
          {`${view.notes} in chat`}
        </Button>
      )}
      {/* Nothing to size or annotate until there's a page. */}
      {!blank && (
        <>
          <Button ref={sizes} variant="ghost" size="md" icon={deviceGlyph(view.device)} tooltip={menu ? undefined : "Screen size"} selected={menu} onClick={() => setMenu(!menu)}>
            {view.label}
          </Button>
          <MenuPopover open={menu} anchor={sizes.current} entries={entries} width={240} align="end" onClose={() => setMenu(false)} />
          <IconToggle icon="crosshair" size="md" on={view.annotating} tooltip={view.annotating ? "Stop annotating" : "Annotate"} onClick={() => invoke("page_annotate", { id, on: !view.annotating }).catch(() => {})} />
        </>
      )}
    </div>
  );
}

const same = (a: Rect | null, b: Rect | null) => !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The page's pane: measured every frame while it shows (panels slide, the
 *  window resizes), the page laid into it, a preset's screen edged. The app
 *  is cut away where the page shows (it paints the window's ground), so only
 *  covers (menus, toasts: drawn outside it) are drawn over the page. */
function PagePane({ id, viewport, canvas }: { id: number; viewport: Viewport; canvas: boolean }) {
  const pane = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [origin, setOrigin] = useState<Rect | null>(null);
  const force = useRef(false);
  const key = `${viewport.preset}:${viewport.rotated}:${canvas}`;
  useEffect(() => {
    force.current = true;
  }, [key]);
  useLayoutEffect(() => {
    let frame = 0;
    let sent: Rect | null = null;
    let live = true;
    const measure = () => {
      frame = requestAnimationFrame(measure);
      const el = pane.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const rect = { x: r.x, y: r.y, width: r.width, height: r.height };
      if (same(rect, sent) && !force.current) return;
      sent = rect;
      force.current = false;
      invoke<Layout | null>("page_place", { id, pane: rect })
        .then((l) => {
          if (!live) return;
          setOrigin(rect);
          setLayout(l);
          cut(l?.page ?? null);
        })
        .catch(() => {});
    };
    measure();
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      cut(null);
      // Out of sight: hidden, and parked off-screen.
      invoke("page_place", { id, pane: null }).catch(() => {});
    };
  }, [id]);

  const at = (r: Rect) => (origin ? { left: r.x - origin.x, top: r.y - origin.y, width: r.width, height: r.height } : undefined);
  return (
    <div ref={pane} className="browser-pane" data-framed={layout?.frame ? "" : undefined}>
      {layout?.frame && <div className="browser-screen" style={at(layout.frame)} />}
      {layout && <div className="browser-hole" data-hole="" style={at(layout.page)} />}
    </div>
  );
}

/** Cut the app away over `rect` (the window's CSS pixels), or mend it. */
function cut(rect: Rect | null) {
  const app = document.querySelector<HTMLElement>(".app");
  if (!app) return;
  if (!rect) {
    delete app.dataset.cut;
    return;
  }
  app.dataset.cut = "";
  app.style.setProperty("--cut-x", `${rect.x}px`);
  app.style.setProperty("--cut-y", `${rect.y}px`);
  app.style.setProperty("--cut-w", `${rect.width}px`);
  app.style.setProperty("--cut-h", `${rect.height}px`);
}

/** A blank tab: what to type, and what in the project to open. */
function StartPage({ id }: { id: number }) {
  const { project } = useCurrent();
  const pid = project?.id ?? null;
  const [start, again] = usePoll<{ canvases: CanvasEntry[]; servers: ServerEntry[] }>(() => invoke("browser_start", { project: pid }), 2000, pid, { canvases: [], servers: [] });
  const go = (url: string) => invoke("page_navigate", { id, input: url }).catch(() => {});
  return (
    <div className="browser-start">
      <div className="browser-start-column">
        <div className="browser-start-title">Open a page</div>
        <div className="browser-start-lead">
          Type an address above, a port like <code>:3000</code>, or a path in the project.
        </div>
        {start.servers.length > 0 && (
          <div className="browser-start-list">
            <div className="browser-start-heading">Running in this project</div>
            {start.servers.map((s) => (
              <div key={s.port} className="browser-start-row">
                <button type="button" className="browser-start-item" onClick={() => void go(`http://localhost:${s.port}`)}>
                  <span className="browser-start-tile">
                    <span className="browser-server-dot" />
                  </span>
                  <span className="browser-start-name mono">{`localhost:${s.port}`}</span>
                  <span className="browser-start-hint">{`${s.command} · ${s.place}`}</span>
                </button>
                <span className="browser-server-stop">
                  <Button variant="ghost" size="md" icon="stop" tooltip="Stop server" onClick={() => void stopServer(pid, s).then(again)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {start.canvases.length > 0 && (
          <div className="browser-start-list">
            <div className="browser-start-heading">Canvases</div>
            {start.canvases.map((c) => (
              <div key={c.dir} className="browser-start-row">
                <button type="button" className="browser-start-item" onClick={() => void openCanvasHere(id, c, go)}>
                  <span className="browser-start-tile">
                    <Icon name={canvasGlyph(c)} size={15} />
                  </span>
                  <span className="browser-start-name">{c.name}</span>
                  <span className="browser-start-hint">{c.detail}</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A canvas picked on a blank tab: the tab already showing it, else this one. */
async function openCanvasHere(id: number, c: CanvasEntry, go: (url: string) => Promise<unknown>) {
  const project = ws.store.get().project;
  const target = await invoke<{ url: string; page: number | null }>("canvas_target", { project, folder: c.dir }).catch(() => null);
  if (target?.page != null && target.page !== id) return openCanvas(c.dir);
  await go(c.url);
}
