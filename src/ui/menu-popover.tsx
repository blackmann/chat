import { useId } from "react";
import { Menu, type MenuEntries } from "./menu";
import { Popover } from "./popover";
import type { Align, Anchor, Side } from "./place";

export interface MenuPopoverProps {
  open: boolean;
  anchor: Anchor | null;
  entries: MenuEntries;
  onClose: (chosen: boolean) => void;
  search?: string;
  width?: number;
  side?: Side;
  align?: Align;
  gap?: number;
}

/** A menu in a drop that grows out of what opened it. */
export function MenuPopover({ open, anchor, entries, onClose, search, width, side, align, gap }: MenuPopoverProps) {
  // Shared with its submenus, so pressing in one isn't clicking away.
  const owner = useId();
  return (
    <Popover open={open} anchor={anchor} onClose={() => onClose(false)} side={side} align={align} gap={gap} bubble owner={owner}>
      <Menu entries={entries} search={search} width={width} onClose={onClose} chrome={false} owner={owner} />
    </Popover>
  );
}
