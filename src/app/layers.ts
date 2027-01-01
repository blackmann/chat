// Tells the backend (src-tauri/src/layers.rs) where pages show through this
// webview and what of ours floats over them. Holes are elements marked
// `data-hole` (the browser tab's page area); covers are whatever the design
// system reports through `setCoverReporter` (menus, tooltips, toasts,
// dialogs). A click in a hole and not under a cover goes to the page below.
import { invoke } from "@tauri-apps/api/core";
import { setCoverReporter } from "../ui";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

let covers: Rect[] = [];
let frame = 0;
let last = "";

const rect = (r: DOMRect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

function holes(): Rect[] {
  return [...document.querySelectorAll("[data-hole]")]
    .filter((e) => (e as HTMLElement).offsetParent !== null || getComputedStyle(e).position === "fixed")
    .map((e) => rect(e.getBoundingClientRect()))
    .filter((r) => r.width > 0 && r.height > 0);
}

/** Send the shape on the next frame, if it changed. */
export function reportLayers() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const shape = { holes: holes(), covers };
    const key = JSON.stringify(shape);
    if (key === last) return;
    last = key;
    invoke("layers_set", shape).catch(() => {});
  });
}

/** Start reporting: once, as the app mounts. */
export function startLayers(): () => void {
  setCoverReporter((rects) => {
    covers = rects.map(rect);
    reportLayers();
  });
  // Holes come and go with tabs and move with the panels.
  const resizes = new ResizeObserver(reportLayers);
  const watch = () => document.querySelectorAll("[data-hole]").forEach((e) => resizes.observe(e));
  const mutations = new MutationObserver(() => {
    watch();
    reportLayers();
  });
  mutations.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-hole", "style", "class", "hidden"] });
  watch();
  window.addEventListener("resize", reportLayers);
  reportLayers();
  return () => {
    resizes.disconnect();
    mutations.disconnect();
    window.removeEventListener("resize", reportLayers);
  };
}
