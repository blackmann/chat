import { overlayRoot } from "../ui/overlays";
import { place } from "../ui/place";

/*
 * The app's tooltip for elements CodeMirror draws itself (gutter markers),
 * where the React <Tooltip> can't wrap them: the same look and delay.
 */

const DELAY = 500;

let shown: HTMLElement | null = null;
let timer = 0;

function hide() {
  window.clearTimeout(timer);
  shown?.remove();
  shown = null;
}

/** Show `text()` under `element` after the pointer rests on it; null shows nothing. */
export function attachTip(element: HTMLElement, text: () => string | null) {
  element.addEventListener("pointerenter", () => {
    hide();
    timer = window.setTimeout(() => {
      const content = text();
      if (!content || !element.isConnected) return;
      const tip = document.createElement("div");
      tip.className = "tooltip";
      tip.role = "tooltip";
      const span = document.createElement("span");
      span.className = "tooltip-text";
      span.textContent = content;
      tip.append(span);
      tip.style.opacity = "0";
      overlayRoot().append(tip);
      const at = place(element.getBoundingClientRect(), { width: tip.offsetWidth, height: tip.offsetHeight }, { side: "below", align: "center", gap: 6 });
      Object.assign(tip.style, { left: `${at.left}px`, top: `${at.top}px`, opacity: "" });
      tip.dataset.side = at.side;
      shown = tip;
    }, DELAY);
  });
  element.addEventListener("pointerleave", hide);
  element.addEventListener("pointerdown", hide);
}
