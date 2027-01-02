import { useState, type MouseEvent, type ReactNode } from "react";
import type { MenuEntries } from "./menu";
import { MenuPopover } from "./menu-popover";

export interface ContextMenuProps {
  /** Where it was asked for; null while it's closed. */
  at: { x: number; y: number } | null;
  entries: MenuEntries;
  onClose: (chosen: boolean) => void;
  search?: string;
  width?: number;
}

/** A menu at the pointer, kept inside the window. */
export function ContextMenu({ at, entries, onClose, search, width }: ContextMenuProps) {
  return <MenuPopover open={!!at} anchor={at} entries={entries} onClose={onClose} search={search} width={width} gap={0} />;
}

/**
 * A right-click menu for an element: spread `onContextMenu` on it and render
 * `menu` anywhere. `entries` is asked for when it opens, for what was clicked.
 */
export function useContextMenu(entries: (event: MouseEvent) => MenuEntries | null, { live, ...options }: { search?: string; width?: number; /** Rows are made again on each draw while it's open, for ones still being found. */ live?: boolean } = {}) {
  const [open, setOpen] = useState<{ at: { x: number; y: number }; entries: MenuEntries; event: MouseEvent } | null>(null);
  const onContextMenu = (event: MouseEvent) => {
    const made = entries(event);
    if (!made) return;
    event.preventDefault();
    setOpen({ at: { x: event.clientX, y: event.clientY }, entries: made, event });
  };
  const shown = open ? ((live && entries(open.event)) || open.entries) : [];
  const menu: ReactNode = <ContextMenu at={open?.at ?? null} entries={shown} onClose={() => setOpen(null)} {...options} />;
  return { onContextMenu, menu, open: !!open };
}
