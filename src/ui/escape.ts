import { useEffect, useEffectEvent } from "react";

/*
 * Escape closes what's on top and only that: a dialog over a popover, or a
 * submenu over its menu. Whatever floats registers here as it opens.
 */

const stack: Array<() => void> = [];

if (typeof document !== "undefined") {
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || !stack.length) return;
    event.preventDefault();
    stack[stack.length - 1]();
  });
}

export function useEscape(onEscape: () => void, active = true) {
  const handler = useEffectEvent(onEscape);
  useEffect(() => {
    if (!active) return;
    const entry = () => handler();
    stack.push(entry);
    return () => {
      stack.splice(stack.indexOf(entry), 1);
    };
  }, [active]);
}
