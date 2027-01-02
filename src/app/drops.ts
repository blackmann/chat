// Files dragged in from Finder (or any app). The webview's own drag-drop
// handler is on (window.rs), so HTML drag and drop never sees them: Tauri
// says where the pointer is and, on the drop, the paths. Whatever takes
// files marks itself `data-drop-zone="<kind>"` (plus its own data), and registers
// what a drop of that kind does. The element under the pointer gets
// `data-drop-over` while files hover, for its highlight.
//
// Drags inside the interface (tabs, projects, rows) don't use this: they go
// by the pointer (drag.ts), as HTML drags would be swallowed by the handler.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { Path } from "../ipc";

export type DropHandler = (paths: Path[], target: HTMLElement) => void;
/** Files came over a zone of this kind (`on`), or left it. */
export type OverHandler = (on: boolean, target: HTMLElement) => void;

const handlers = new Map<string, DropHandler>();
const overs = new Map<string, OverHandler>();
let over: HTMLElement | null = null;

/** What a drop on `[data-drop-zone=kind]` does. Returns the unregister. */
export function onDrop(kind: string, handler: DropHandler, over?: OverHandler): () => void {
  handlers.set(kind, handler);
  if (over) overs.set(kind, over);
  return () => {
    if (handlers.get(kind) === handler) handlers.delete(kind);
    if (over && overs.get(kind) === over) overs.delete(kind);
  };
}

function targetAt(x: number, y: number): HTMLElement | null {
  const element = document.elementFromPoint(x, y);
  const target = element?.closest<HTMLElement>("[data-drop-zone]") ?? null;
  return target && handlers.has(target.dataset.dropZone!) ? target : null;
}

function hover(target: HTMLElement | null) {
  if (over === target) return;
  if (over) {
    over.removeAttribute("data-drop-over");
    overs.get(over.dataset.dropZone!)?.(false, over);
  }
  over = target;
  if (over) {
    over.setAttribute("data-drop-over", "");
    overs.get(over.dataset.dropZone!)?.(true, over);
  }
}

/** What a drop's position is in, per CSS pixel. Tauri calls it physical, but
 *  only Windows' is: macOS and Linux give points, whatever the screen's scale. */
const dropScale = () => (navigator.userAgent.includes("Windows") ? devicePixelRatio : 1);

/** Start listening: once, as the app mounts. */
export function startDrops(): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  getCurrentWebview()
    .onDragDropEvent((event) => {
      const p = event.payload;
      const at = "position" in p ? { x: p.position.x / dropScale(), y: p.position.y / dropScale() } : null;
      if (p.type === "enter" || p.type === "over") hover(at && targetAt(at.x, at.y));
      else if (p.type === "drop") {
        const target = at && targetAt(at.x, at.y);
        hover(null);
        if (target && p.paths.length) handlers.get(target.dataset.dropZone!)?.(p.paths, target);
      } else hover(null);
    })
    .then((fn) => (stopped ? fn() : (unlisten = fn)))
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
}
