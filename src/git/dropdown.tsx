import { useRef, useState, type ReactNode } from "react";
import { MenuPopover, Tooltip, type Align, type MenuEntries, type Side } from "../ui";

/**
 * A trigger of any look that opens a menu beside it, as popover_trigger did:
 * its tooltip gives way while the menu is open.
 */
export function Dropdown({
  children,
  entries,
  search,
  width,
  side = "below",
  align = "start",
  tooltip,
  disabled,
  className = "",
  label,
}: {
  children: ReactNode;
  entries: MenuEntries;
  search?: string;
  width?: number;
  side?: Side;
  align?: Align;
  tooltip?: string;
  disabled?: boolean;
  className?: string;
  label?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip content={tooltip} disabled={!tooltip || open}>
        <button
          ref={trigger}
          type="button"
          className={`git-trigger ${className}`}
          data-open={open || undefined}
          disabled={disabled}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label ?? tooltip}
          onClick={() => setOpen(!open)}
        >
          {children}
        </button>
      </Tooltip>
      {<MenuPopover open={open} anchor={trigger.current} entries={entries} search={search} width={width} side={side} align={align} onClose={() => setOpen(false)} />}
    </>
  );
}
