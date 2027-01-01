// A scroller's fades, as scroll_fades drew them: each end dissolves into
// the sheet only while there's more out of view there, over up to `size` px.
import { useEffect, type RefObject } from "react";

export function useFades(scroller: RefObject<HTMLElement | null>, size = 48) {
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => {
      const above = el.scrollTop;
      const below = el.scrollHeight - el.clientHeight - above;
      el.style.setProperty("--fade-top", `${Math.min(size, Math.max(0, above))}px`);
      el.style.setProperty("--fade-bottom", `${Math.min(size, Math.max(0, below))}px`);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [scroller, size]);
}
