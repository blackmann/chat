// Dragging inside the interface by the pointer: tabs along the strip,
// projects along the rail, rows of the Files page onto folders. (HTML drag
// and drop would be taken by the webview's file-drop handler; see drops.ts.)
// A press that doesn't move past a few pixels stays a click.
import type { PointerEvent as ReactPointerEvent } from "react";
import { overlayRoot } from "../ui";

export interface DragOptions {
  /** How far the pointer goes before it's a drag. */
  threshold?: number;
  /** A picture of what's dragged, following the pointer: the pressed element, faded, by default. */
  ghost?: HTMLElement | false;
  onStart?: () => void;
  onMove: (x: number, y: number) => void;
  /** `cancelled` when Escape was pressed. */
  onEnd: (x: number, y: number, cancelled: boolean) => void;
}

/** Starts following the press; says how to call the drag off (as if Escape
 *  were pressed), for one handed elsewhere (to macOS, out of the window). */
export function startDrag(event: ReactPointerEvent<HTMLElement>, options: DragOptions): (() => void) | undefined {
  if (event.button !== 0) return;
  const source = event.currentTarget;
  const from = { x: event.clientX, y: event.clientY };
  const threshold = options.threshold ?? 4;
  let dragging = false;
  let ghost: HTMLElement | null = null;
  let offset = { x: 0, y: 0 };

  const begin = () => {
    dragging = true;
    document.documentElement.dataset.dragging = "";
    if (options.ghost !== false) {
      const box = source.getBoundingClientRect();
      offset = { x: from.x - box.left, y: from.y - box.top };
      ghost = options.ghost || (source.cloneNode(true) as HTMLElement);
      ghost.classList.add("drag-ghost");
      ghost.style.width = `${box.width}px`;
      ghost.style.height = `${box.height}px`;
      overlayRoot().append(ghost);
    }
    options.onStart?.();
  };
  const place = (x: number, y: number) => {
    if (ghost) ghost.style.transform = `translate(${x - offset.x}px, ${y - offset.y}px)`;
  };
  const move = (e: PointerEvent) => {
    if (!dragging && Math.hypot(e.clientX - from.x, e.clientY - from.y) < threshold) return;
    if (!dragging) begin();
    place(e.clientX, e.clientY);
    options.onMove(e.clientX, e.clientY);
  };
  const finish = (x: number, y: number, cancelled: boolean) => {
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("keydown", key, true);
    if (!dragging) return;
    // Once: a drag called off may still hear its button come up.
    dragging = false;
    ghost?.remove();
    delete document.documentElement.dataset.dragging;
    // The click that ends a drag isn't one.
    const swallow = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    document.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => document.removeEventListener("click", swallow, true), 0);
    options.onEnd(x, y, cancelled);
  };
  const up = (e: PointerEvent) => finish(e.clientX, e.clientY, false);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !dragging) return;
    e.preventDefault();
    e.stopPropagation();
    finish(from.x, from.y, true);
  };
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("keydown", key, true);
  return () => finish(from.x, from.y, true);
}
