// Fonts: the theme's variables from the settings (theme.rs's set_fonts,
// set_editor_font, set_terminal_font), the defaults, and the installed
// families the menus offer.
import { invoke } from "@tauri-apps/api/core";
import type { Settings } from "../ipc";
import { isMac } from "../ui";

export const UI_SIZE = 13;
export const MONO_SIZE = 12;
/** The code font when none is chosen: one every install of the system has. */
export const DEFAULT_MONO = isMac ? "Menlo" : "Consolas";
export const SYSTEM_UI = "system-ui, -apple-system, \"Segoe UI\", sans-serif";

/** A family as CSS names it, falling back the way the theme does. */
export const quote = (family: string) => `"${family.replace(/"/g, '\\"')}"`;
export const uiStack = (family: string | null | undefined) => (family ? `${quote(family)}, ${SYSTEM_UI}` : SYSTEM_UI);
export const monoStack = (family: string | null | undefined) => `${quote(family || DEFAULT_MONO)}, Menlo, Consolas, ui-monospace, monospace`;

type Fonts = Pick<
  Settings,
  "ui_font" | "ui_font_size" | "ui_font_weight" | "mono_font" | "mono_font_size" | "mono_font_weight" | "editor_font" | "editor_font_size" | "terminal_font" | "terminal_font_size"
>;

/** Set the theme's font variables on `root` from the settings; unset ones
 *  go back to theme.css's defaults. For every window that draws the app. */
export function applyFonts(settings: Partial<Fonts> | null | undefined, root: HTMLElement = document.documentElement) {
  const style = root.style;
  const set = (name: string, value: string | null) => (value == null ? style.removeProperty(name) : style.setProperty(name, value));
  const px = (n: number | null | undefined) => (n == null ? null : `${n}px`);
  const s = settings ?? {};
  set("--ui-font", s.ui_font ? uiStack(s.ui_font) : null);
  set("--ui-size", px(s.ui_font_size));
  set("--ui-weight", s.ui_font_weight == null ? null : String(s.ui_font_weight));
  set("--mono-font", s.mono_font ? monoStack(s.mono_font) : null);
  set("--mono-size", px(s.mono_font_size));
  set("--mono-weight", s.mono_font_weight == null ? null : String(s.mono_font_weight));
  set("--editor-font", s.editor_font ? `${quote(s.editor_font)}, var(--mono-font)` : null);
  set("--editor-size", px(s.editor_font_size));
  set("--terminal-font", s.terminal_font ? `${quote(s.terminal_font)}, var(--mono-font)` : null);
  set("--terminal-size", px(s.terminal_font_size));
}

let families: Promise<string[]> | null = null;

/** Installed families, case-insensitively sorted; read once. */
export function installedFonts(): Promise<string[]> {
  families ??= invoke<string[]>("list_fonts").catch(() => {
    families = null;
    return [];
  });
  return families;
}

/** Monospace families worth offering first, where installed. */
export const SUGGESTED_MONO = [
  "SF Mono",
  "Menlo",
  "Monaco",
  "JetBrains Mono",
  "Fira Code",
  "Berkeley Mono",
  "IBM Plex Mono",
  "Cascadia Code",
  "Cascadia Mono",
  "Consolas",
  "Source Code Pro",
  "Geist Mono",
  "Commit Mono",
  "Iosevka",
  "Hack",
];
/** Interface families worth offering first, where installed. */
export const SUGGESTED_UI = ["SF Pro", "Inter", "Helvetica Neue", "IBM Plex Sans", "Avenir Next", "Geist"];

/** Weights offered for the interface and code fonts; a family without one draws its nearest. */
export const WEIGHTS: [number, string][] = [
  [100, "Thin"],
  [200, "Extra Light"],
  [300, "Light"],
  [400, "Regular"],
  [500, "Medium"],
  [600, "Semibold"],
  [700, "Bold"],
  [800, "Extra Bold"],
  [900, "Black"],
];
