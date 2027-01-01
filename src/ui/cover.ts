import { useEffect, type RefObject } from "react";

/*
 * Pages in the browser tab are native webviews under this (transparent) one,
 * and the window sends each click to whichever is on top at that point. So
 * whatever floats over a page (menus, popovers, tooltips, toasts, dialogs)
 * reports where it is, and the backend lets clicks there reach the UI.
 */

type Reporter = (rects: DOMRect[]) => void;

let reporter: Reporter = () => {};
const covering = new Set<Element>();
let frame = 0;
let last = "";

/** Where covers go: wired to Tauri by whoever owns the webviews. */
export function setCoverReporter(fn: Reporter) {
  reporter = fn;
  last = "";
  schedule();
}

// Measured on the next frame, so a burst of changes is reported once.
function schedule() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const rects = [...covering]
      .map((element) => element.getBoundingClientRect())
      .filter((rect) => rect.width > 0 && rect.height > 0);
    // Reported only when something moved: each report crosses to the backend.
    const key = rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join(";");
    if (key === last) return;
    last = key;
    reporter(rects);
  });
}

const resizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
if (typeof window !== "undefined") {
  window.addEventListener("resize", schedule);
  // Anything scrolling may carry a cover with it.
  window.addEventListener("scroll", schedule, true);
}

/** Cover what `ref` holds while it's mounted. */
export function useCover(ref: RefObject<Element | null>, active = true) {
  useEffect(() => {
    const element = ref.current;
    if (!element || !active) return;
    covering.add(element);
    resizes?.observe(element);
    schedule();
    return () => {
      covering.delete(element);
      resizes?.unobserve(element);
      schedule();
    };
  }, [ref, active]);
}

/** Measure again: for covers that move without resizing, as animations do. */
export function refreshCovers() {
  schedule();
}
