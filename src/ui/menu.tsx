import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useCover } from "./cover";
import { Icon, type IconName } from "./icon";
import { overlayRoot } from "./overlays";
import { MARGIN } from "./place";

/*
 * A Zed-style popover menu, as menu.rs drew it: optional search, section
 * labels, roomy rounded rows, trailing check marks, submenus and keyboard
 * navigation. Entries can be a function, called on every render, so check
 * marks reflect live state while a multi-select menu stays open.
 */

export interface MenuItem {
  label: string;
  /** A note after the label, in another colour, such as a file's folder. It gives way first. */
  detail?: string;
  /** Cut a detail that doesn't fit at its start, keeping its end: for a branch name. */
  keepDetailEnd?: boolean;
  /** A sentence about the item, on its own line under the label. */
  description?: string;
  icon?: IconName;
  /** A picture in place of the icon, such as an app's. */
  image?: string;
  /** A small coloured dot before the label, for a status. Any CSS colour. */
  dot?: string;
  checked?: boolean;
  /** Levels it's nested under the item above: its icon lines up with that item's label. */
  indent?: number;
  disabled?: boolean;
  /** Stay open after it's picked, for multi-select lists. */
  keepOpen?: boolean;
  /** Set the label in this font family (font pickers preview themselves). */
  font?: string;
  /** A binding, shown at the far right as the system writes it. */
  shortcut?: string;
  /** Entries shown beside this one when it's highlighted (hover or →). */
  submenu?: MenuEntries;
  onSelect?: () => void;
}

export type MenuEntry =
  | MenuItem
  /** A section label, with an optional small action at its far right, such as "Unset". */
  | { section: string; action?: { label: string; onSelect: () => void } }
  | "separator"
  /** An item made from what's typed in the search (such as "Create branch …"): shown whatever the filter, and not while it's empty. */
  | { query: (text: string) => MenuItem | null };

export type MenuEntries = MenuEntry[] | (() => MenuEntry[]);

export interface MenuProps {
  entries: MenuEntries;
  /** The search field's placeholder; without one there's no search. */
  search?: string;
  width?: number;
  /** `chosen` is true when an item was picked. */
  onClose: (chosen: boolean) => void;
  /** Draw its own surface, border and shadow; off when a drop draws them. */
  chrome?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Shared by a menu and its submenus, so pressing in one isn't clicking away from the other. */
  owner?: string;
  /** This menu is another's submenu: ← and Escape go back to it. */
  onBack?: () => void;
  /** Highlight the first item from the start, as a submenu opened by key does. */
  highlightFirst?: boolean;
  /** Take the keys as it opens. */
  autoFocus?: boolean;
}

type Row = { kind: "item"; item: MenuItem; query?: boolean } | { kind: "section"; text: string; action?: { label: string; onSelect: () => void } } | { kind: "separator" };

/** What shows: while searching, only matching items, without section chrome. */
function visible(entries: MenuEntry[], typed: string): Row[] {
  const rows: Row[] = [];
  for (const entry of entries) {
    if (entry === "separator") rows.push({ kind: "separator" });
    else if ("section" in entry) rows.push({ kind: "section", text: entry.section, action: entry.action });
    else if ("query" in entry) {
      const item = typed ? entry.query(typed) : null;
      if (item) rows.push({ kind: "item", item, query: true });
    } else rows.push({ kind: "item", item: entry });
  }
  const query = typed.toLowerCase();
  if (!query) return rows;
  return rows.filter(
    (row) =>
      row.kind === "item" &&
      (row.query || [row.item.label, row.item.detail, row.item.description].some((text) => text?.toLowerCase().includes(query))),
  );
}

const selectable = (rows: Row[]) => rows.flatMap((row, i) => (row.kind === "item" && !row.item.disabled ? [i] : []));

export function Menu({ entries, search, width = 240, onClose, chrome = true, className = "", style, owner, onBack, highlightFirst, autoFocus = true }: MenuProps) {
  const generated = useId();
  const group = owner ?? generated;
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState("");
  const rows = visible(typeof entries === "function" ? entries() : entries, typed.trim());
  const items = selectable(rows);
  const [highlighted, setHighlighted] = useState<number | null>(highlightFirst ? (items[0] ?? null) : null);
  // The submenu showing: its item, and whether keys go to it.
  const [sub, setSub] = useState<{ index: number; focus: boolean } | null>(null);

  useEffect(() => {
    if (autoFocus) (input.current ?? root.current)?.focus({ preventScroll: true });
  }, []);

  const focusSelf = () => (input.current ?? root.current)?.focus({ preventScroll: true });

  const open = (index: number, focus: boolean) => {
    const row = rows[index];
    setSub(row?.kind === "item" && row.item.submenu ? { index, focus } : null);
  };

  const activate = (index: number) => {
    const row = rows[index];
    if (row?.kind !== "item" || row.item.disabled) return;
    if (row.item.submenu) return open(index, true);
    row.item.onSelect?.();
    if (!row.item.keepOpen) onClose(true);
  };

  const step = (down: boolean) => {
    if (!items.length) return;
    const at = highlighted === null ? -1 : items.indexOf(highlighted);
    const next = at < 0 ? (down ? 0 : items.length - 1) : (at + (down ? 1 : items.length - 1)) % items.length;
    setHighlighted(items[next]);
    list.current?.querySelector(`[data-index="${items[next]}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    // A submenu's keys are its own: it's drawn in the overlay layer, but its
    // events still bubble through here.
    if (!root.current?.contains(event.target as Node)) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    switch (event.key) {
      case "ArrowDown":
        handled();
        return step(true);
      case "ArrowUp":
        handled();
        return step(false);
      case "Home":
      case "End":
        // The search field keeps these for its caret.
        if (input.current) return;
        handled();
        if (items.length) setHighlighted(items[event.key === "Home" ? 0 : items.length - 1]);
        return;
      case "Enter": {
        handled();
        const target = highlighted ?? items[0];
        if (target !== undefined) activate(target);
        return;
      }
      case "ArrowRight":
        if (highlighted === null || rows[highlighted]?.kind !== "item") return;
        if (!(rows[highlighted] as { item: MenuItem }).item.submenu) return;
        handled();
        return open(highlighted, true);
      case "ArrowLeft":
        if (!onBack) return;
        handled();
        return onBack();
      case "Escape":
        handled();
        return onBack ? onBack() : onClose(false);
      case "Tab":
        handled();
        return onClose(false);
    }
  };

  const subRow = sub ? rows[sub.index] : undefined;
  const subItem = subRow?.kind === "item" ? subRow.item : undefined;

  return (
    <div
      ref={root}
      className={`menu ${chrome ? "menu-chrome" : ""} ${className}`}
      style={{ ...style, width }}
      role="menu"
      tabIndex={-1}
      data-owner={group}
      onKeyDown={onKeyDown}
    >
      {search !== undefined && (
        <div className="menu-search">
          <Icon name="search" size={14} className="menu-search-icon" />
          <input
            ref={input}
            value={typed}
            placeholder={search}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setTyped(event.target.value);
              setHighlighted(null);
              setSub(null);
            }}
          />
        </div>
      )}
      <div className="menu-clip">
        <div ref={list} className="menu-list">
          {rows.map((row, i) => {
            if (row.kind === "separator") return <hr key={i} className="menu-separator" />;
            if (row.kind === "section")
              return (
                <div key={i} className="menu-section" data-first={i === 0 || undefined}>
                  <span>{row.text}</span>
                  {row.action && (
                    <button
                      type="button"
                      className="menu-section-action"
                      tabIndex={-1}
                      onClick={() => {
                        row.action!.onSelect();
                        onClose(true);
                      }}
                    >
                      {row.action.label}
                    </button>
                  )}
                </div>
              );
            return (
              <MenuRow
                key={i}
                index={i}
                item={row.item}
                highlighted={highlighted === i}
                open={sub?.index === i}
                onHover={() => {
                  if (highlighted === i) return;
                  setHighlighted(i);
                  // Hovering another item closes a submenu, or opens its own.
                  open(i, false);
                }}
                onActivate={() => activate(i)}
              />
            );
          })}
          {!rows.length && <div className="menu-empty">{typed.trim() ? "No matches" : "Nothing here yet"}</div>}
        </div>
      </div>
      {sub && subItem?.submenu && (
        <Submenu
          key={sub.index}
          row={() => list.current?.querySelector(`[data-index="${sub.index}"]`) ?? null}
          entries={subItem.submenu}
          focus={sub.focus}
          owner={group}
          onClose={onClose}
          onBack={() => {
            setSub(null);
            focusSelf();
          }}
        />
      )}
    </div>
  );
}

interface RowProps {
  index: number;
  item: MenuItem;
  highlighted: boolean;
  open: boolean;
  onHover: () => void;
  onActivate: () => void;
}

function MenuRow({ index, item, highlighted, open, onHover, onActivate }: RowProps) {
  return (
    <div
      className="menu-item"
      role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={item.checked}
      aria-disabled={item.disabled || undefined}
      aria-haspopup={item.submenu ? "menu" : undefined}
      aria-expanded={item.submenu ? open : undefined}
      data-index={index}
      data-highlighted={highlighted || undefined}
      data-description={item.description ? true : undefined}
      style={item.indent ? { paddingLeft: 8 + 22 * item.indent } : undefined}
      onPointerMove={item.disabled ? undefined : onHover}
      onClick={item.disabled ? undefined : onActivate}
    >
      {item.image && <img className="menu-image" src={item.image} alt="" draggable={false} />}
      {item.icon && <Icon name={item.icon} className="menu-icon" />}
      {item.dot && <span className="menu-dot" style={{ background: item.dot }} />}
      <span className="menu-text" data-detail={item.detail ? true : undefined}>
        <span className="menu-label" style={item.font ? { fontFamily: item.font } : undefined}>
          {item.label}
        </span>
        {item.description && <span className="menu-description">{item.description}</span>}
      </span>
      {item.checked && <Icon name="check" className="menu-check" />}
      {item.detail && <Detail text={item.detail} keepEnd={item.keepDetailEnd} />}
      {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
      {item.submenu && <Icon name="chevron-right" className="menu-chevron" />}
    </div>
  );
}

function Detail({ text, keepEnd }: { text: string; keepEnd?: boolean }): ReactNode {
  // Right to left, the ellipsis goes at the start; the text inside still reads left to right.
  return keepEnd ? (
    <span className="menu-detail keep-end">
      <bdi>{text}</bdi>
    </span>
  ) : (
    <span className="menu-detail">{text}</span>
  );
}

const SUB_WIDTH = 220;

interface SubmenuProps {
  row: () => Element | null;
  entries: MenuEntries;
  focus: boolean;
  owner: string;
  onClose: (chosen: boolean) => void;
  onBack: () => void;
}

/**
 * A submenu, beside its item and level with it: to the right, or to the left
 * when it wouldn't fit there, as snapping it back inside the window would
 * cover the menu it came from.
 */
function Submenu({ row, entries, focus, owner, onClose, onBack }: SubmenuProps) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  useCover(panel);

  useLayoutEffect(() => {
    const at = row()?.getBoundingClientRect();
    if (!at || !panel.current) return;
    const height = panel.current.offsetHeight;
    const right = at.right + 6 + SUB_WIDTH + MARGIN <= window.innerWidth;
    setPosition({
      left: right ? at.right + 6 : at.left - 6 - SUB_WIDTH,
      top: Math.max(MARGIN, Math.min(at.top - 5, window.innerHeight - MARGIN - height)),
    });
  }, []);

  return createPortal(
    <div ref={panel} className="submenu" data-owner={owner} style={{ left: position?.left ?? 0, top: position?.top ?? 0, opacity: position ? undefined : 0 }}>
      <Menu
        entries={entries}
        width={SUB_WIDTH}
        owner={owner}
        onClose={onClose}
        onBack={onBack}
        highlightFirst={focus}
        // Hovered open, it leaves the keys with the menu it came from.
        autoFocus={focus}
        key={focus ? "focused" : "hovered"}
      />
    </div>,
    overlayRoot(),
  );
}
