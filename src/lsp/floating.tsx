// What floats by the pointer when looking things up: a short notice that
// fades on its own ("No definition found"), and the list of places to pick
// from when there are several (lsp.rs's LOCATIONS popover, 460 wide).
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Store, useStore, type Path } from "../ipc";
import { Menu, Popover, overlayRoot, type MenuEntry } from "../ui";
import type { Place } from "./ipc";

/** Where the pointer last was, for what opens by a key (F12) rather than a click. */
export const pointer = { x: 0, y: 0 };
if (typeof window !== "undefined") {
  const note = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  };
  window.addEventListener("pointermove", note, { capture: true, passive: true });
  window.addEventListener("pointerdown", note, { capture: true, passive: true });
}

interface Notice {
  text: string;
  x: number;
  y: number;
  id: number;
}
const noticeStore = new Store<Notice | null>(null);
let ticket = 0;

/** A short note by the pointer that fades on its own, after 1.8s. */
export function notice(text: string, at: { x: number; y: number } = pointer) {
  const id = ++ticket;
  noticeStore.set({ text, x: at.x, y: at.y, id });
  window.setTimeout(() => noticeStore.get()?.id === id && noticeStore.set(null), 1800);
}

interface Locations {
  title: string;
  places: Place[];
  x: number;
  y: number;
  pick: (place: Place) => void;
}
const locationsStore = new Store<Locations | null>(null);

/** List places to pick from, by the pointer. */
export function showLocations(title: string, places: Place[], pick: (place: Place) => void, at: { x: number; y: number } = pointer) {
  locationsStore.set({ title, places, pick, x: at.x, y: at.y });
}

/**
 * The notice and the locations list; mount once, anywhere (they portal to
 * the overlay layer). `relative` names a path as the list shows it.
 */
export function LspFloating({ relative = (p) => p }: { relative?: (path: Path) => string }) {
  const shown = useStore(noticeStore);
  const locations = useStore(locationsStore);
  const [fading, setFading] = useState(false);
  useEffect(() => {
    setFading(false);
    if (!shown) return;
    const t = window.setTimeout(() => setFading(true), 1500);
    return () => window.clearTimeout(t);
  }, [shown?.id]);

  const entries: MenuEntry[] = locations
    ? [
        { section: locations.title },
        ...locations.places.map((p) => ({
          label: `${relative(p.path)}:${p.range.start.line + 1}`,
          description: p.text,
          onSelect: () => locations.pick(p),
        })),
      ]
    : [];
  return (
    <>
      {shown &&
        createPortal(
          <div className="lsp-notice" data-fading={fading || undefined} style={{ left: shown.x, top: shown.y + 18 }}>
            {shown.text}
          </div>,
          overlayRoot(),
        )}
      <Popover open={!!locations} anchor={locations ? { x: locations.x, y: locations.y + 18 } : null} onClose={() => locationsStore.set(null)} bubble>
        <Menu
          entries={entries}
          width={460}
          search={locations && locations.places.length > 8 ? "Filter…" : undefined}
          onClose={() => locationsStore.set(null)}
          chrome={false}
          autoFocus
        />
      </Popover>
    </>
  );
}
