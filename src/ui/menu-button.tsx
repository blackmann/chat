import { useRef, useState } from "react";
import { Button, type ButtonProps } from "./button";
import type { MenuEntries } from "./menu";
import { MenuPopover } from "./menu-popover";
import type { Align, Side } from "./place";

export interface MenuButtonProps extends Omit<ButtonProps, "onClick"> {
  entries: MenuEntries;
  /** The search field's placeholder; without one there's no search. */
  search?: string;
  /** The menu's width. */
  width?: number;
  side?: Side;
  /** The side of the button the menu lines up with. */
  align?: Align;
  onOpenChange?: (open: boolean) => void;
}

/** A button that opens a menu beside it. */
export function MenuButton({ entries, search, width, side = "below", align = "start", onOpenChange, tooltip, ...button }: MenuButtonProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const change = (open: boolean) => {
    setOpen(open);
    onOpenChange?.(open);
  };
  return (
    <>
      <Button
        {...button}
        ref={trigger}
        // Its tooltip would only cover the menu.
        tooltip={open ? undefined : tooltip}
        aria-label={button["aria-label"] ?? tooltip}
        aria-haspopup="menu"
        aria-expanded={open}
        selected={button.selected || open}
        onClick={() => change(!open)}
        onKeyDown={(event) => {
          button.onKeyDown?.(event);
          if (event.key !== "ArrowDown" || open) return;
          event.preventDefault();
          change(true);
        }}
      />
      <MenuPopover open={open} anchor={trigger.current} entries={entries} search={search} width={width} side={side} align={align} onClose={() => change(false)} />
    </>
  );
}
