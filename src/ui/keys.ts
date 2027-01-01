/*
 * Shortcuts as the system writes them, from a binding's spelling, as
 * core/platform.rs does: `secondary-shift-o` is "⌘ ⇧ O" on a Mac and
 * "Ctrl+Shift+O" elsewhere. `secondary` is ⌘ on a Mac and Ctrl elsewhere.
 */

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const MODIFIERS: Record<string, [mac: string, other: string]> = {
  secondary: ["⌘", "Ctrl"],
  cmd: ["⌘", "Win"],
  ctrl: ["⌃", "Ctrl"],
  alt: ["⌥", "Alt"],
  shift: ["⇧", "Shift"],
  fn: ["Fn", "Fn"],
};

const NAMED: Record<string, [mac: string, other: string]> = {
  enter: ["↩", "Enter"],
  backspace: ["⌫", "Backspace"],
  delete: ["⌦", "Delete"],
  escape: ["Esc", "Esc"],
  tab: ["Tab", "Tab"],
  space: ["Space", "Space"],
  up: ["↑", "↑"],
  down: ["↓", "↓"],
  left: ["←", "←"],
  right: ["→", "→"],
};

/** Each stroke of a binding, as a list of keys to show: [["⌘", "⇧", "O"]]. */
export function strokes(spec: string, mac = isMac): string[][] {
  return spec.split(" ").map((stroke) => {
    // "ctrl--" is Ctrl and the minus key: split off the last key first.
    let mods: string;
    let key: string;
    if (stroke.endsWith("--")) {
      mods = stroke.slice(0, -2);
      key = "-";
    } else {
      const at = stroke.lastIndexOf("-");
      mods = at < 0 ? "" : stroke.slice(0, at);
      key = at < 0 ? stroke : stroke.slice(at + 1);
    }
    const out = mods
      .split("-")
      .filter(Boolean)
      .map((m) => MODIFIERS[m]?.[mac ? 0 : 1] ?? "?");
    out.push(NAMED[key]?.[mac ? 0 : 1] ?? key.toUpperCase());
    return out;
  });
}

/** A binding as text: "⌘ ⇧ O" on a Mac, "Ctrl+Shift+O" elsewhere. */
export function keys(spec: string, mac = isMac): string {
  return strokes(spec, mac)
    .map((keys) => keys.join(mac ? " " : "+"))
    .join(" ");
}

/** `keys` packed tight, for the right-hand column of a menu: "⌘X" on a Mac. */
export function menuKeys(spec: string, mac = isMac): string {
  const text = keys(spec, mac);
  return mac ? text.replaceAll(" ", "") : text;
}
