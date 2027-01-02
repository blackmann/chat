import { useEffect, useState } from "react";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ContextMenu } from "./context-menu";
import { menuKeys } from "./keys";
import type { MenuItem } from "./menu";

type Field = HTMLInputElement | HTMLTextAreaElement;

const FIELDS = "textarea, input:not([type=checkbox], [type=radio], [type=range])";

/** What can be done with the text right-clicked: a field's, or what's selected. */
function itemsFor(target: Element): MenuItem[] {
  const field = target.closest<Field>(FIELDS);
  if (!field) {
    const selection = target.ownerDocument.getSelection();
    const text = selection && !selection.isCollapsed && selection.containsNode(target, true) ? selection.toString() : "";
    return text ? [{ label: "Copy", shortcut: menuKeys("secondary-c"), onSelect: () => void writeText(text) }] : [];
  }
  if (field.disabled) return [];
  const [from, to] = [field.selectionStart ?? 0, field.selectionEnd ?? 0];
  const text = field.value.slice(from, to);
  // The menu had the focus. Edits go in as typing does, so they undo and the field's owner hears of them.
  const edit = (command: "delete" | "insertText", value?: string) => {
    field.focus();
    field.setSelectionRange(from, to);
    document.execCommand(command, false, value);
  };
  const fixed = field.readOnly;
  return [
    { label: "Cut", shortcut: menuKeys("secondary-x"), disabled: !text || fixed, onSelect: () => void writeText(text).then(() => edit("delete")) },
    { label: "Copy", shortcut: menuKeys("secondary-c"), disabled: !text, onSelect: () => void writeText(text) },
    { label: "Paste", shortcut: menuKeys("secondary-v"), disabled: fixed, onSelect: () => void readText().then((pasted) => pasted && edit("insertText", pasted), () => {}) },
    {
      label: "Select All",
      shortcut: menuKeys("secondary-a"),
      disabled: !field.value,
      onSelect: () => {
        field.focus();
        field.select();
      },
    },
  ];
}

/**
 * Stands in for the webview's own right-click menu (Reload, AutoFill), which
 * isn't the app's: text gets its usual items, and anything else without a menu
 * of its own gets none.
 */
export function TextMenu() {
  const [open, setOpen] = useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null);
  useEffect(() => {
    const onMenu = (event: MouseEvent) => {
      // Whoever has a menu for this has already opened it.
      if (event.defaultPrevented) return;
      event.preventDefault();
      const items = event.target instanceof Element ? itemsFor(event.target) : [];
      if (items.length) setOpen({ at: { x: event.clientX, y: event.clientY }, items });
    };
    window.addEventListener("contextmenu", onMenu);
    return () => window.removeEventListener("contextmenu", onMenu);
  }, []);
  return <ContextMenu at={open?.at ?? null} entries={open?.items ?? []} onClose={() => setOpen(null)} width={200} />;
}
