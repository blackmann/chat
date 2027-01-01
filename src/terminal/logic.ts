/*
 * The terminal's rules that don't need a screen: its colours, row height,
 * paste, links and which keys go where. Ported from widgets/src/terminal.rs.
 */

/** ANSI 0–15 as the GPUI terminal drew them, in One Dark and One Light. */
export const ANSI_DARK = [
  "#1d2028", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
  "#5c6370", "#ff7a85", "#b2df92", "#ffd68a", "#80c7ff", "#e29bfa", "#76dbe8", "#ffffff",
];
export const ANSI_LIGHT = [
  "#383a42", "#e45649", "#50a14f", "#c18401", "#4078f2", "#a626a4", "#0184bc", "#a0a1a7",
  "#696c77", "#e45649", "#50a14f", "#c18401", "#4078f2", "#a626a4", "#0184bc", "#fafafa",
];

const ANSI_NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

/** The app's colours a terminal is drawn with, as #rrggbb. */
export interface Colors {
  dark: boolean;
  code: string;
  background: string;
  selected: string;
  amber: string;
}

/** xterm's theme, from the app's colours. */
export function theme({ dark, code, background, selected }: Colors) {
  const ansi = dark ? ANSI_DARK : ANSI_LIGHT;
  return {
    foreground: code,
    background,
    // A block in the text colour, the character under it in the background's.
    cursor: code,
    cursorAccent: background,
    selectionBackground: selected,
    selectionInactiveBackground: selected,
    ...Object.fromEntries(ANSI_NAMES.map((name, i) => [name, ansi[i]])),
  };
}

/** Find's highlights: amber over the background, as xterm wants them opaque. */
export function findColors({ amber, background }: Colors) {
  return {
    matchBackground: mix(amber, background, 0.35),
    matchOverviewRuler: amber,
    activeMatchBackground: mix(amber, background, 0.75),
    activeMatchColorOverviewRuler: amber,
  };
}

/** `a` over `b` at `alpha`, both #rrggbb. */
export function mix(a: string, b: string, alpha: number) {
  const [x, y] = [hex(a), hex(b)];
  if (!x || !y) return a;
  return "#" + x.map((c, i) => Math.round(c * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
}

function hex(color: string): number[] | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  return m ? m.slice(1, 4).map((c) => parseInt(c, 16)) : null;
}

/** `rgb(1, 2, 3)` or `rgba(…)` as a browser computes it, as #rrggbb. */
export function toHex(color: string) {
  if (color.startsWith("#")) return color.slice(0, 7);
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color);
  if (!m) return color;
  return "#" + m.slice(1, 4).map((c) => Number(c).toString(16).padStart(2, "0")).join("");
}

/** A row's height, growing with the font size; never tighter than the 20px it has at the default. */
export function rowHeight(size: number) {
  return Math.max(Math.round((size * 5) / 3), 20);
}

/**
 * Text as the shell should get it pasted: between the bracketed-paste marks
 * when it asked for them (without an escape that could end them early), or
 * with line breaks as the Return key sends them.
 */
export function paste(text: string, bracketed: boolean) {
  if (bracketed) return `\x1b[200~${text.replaceAll("\x1b", "")}\x1b[201~`;
  return text.replace(/\r?\n/g, "\r");
}

/** What reads as a URL in plain output; programs can also mark links themselves (OSC 8). */
export const URL_PATTERN = /(https?:\/\/|file:\/\/|mailto:|ftp:\/\/|ssh:\/\/|git:\/\/)[^\u0000-\u001F\u007F-\u009F<>"\s{}^`]+/;

/** A URL without the punctuation a sentence put after it, or a bracket it didn't open. */
export function trimUrl(text: string) {
  let url = text;
  const count = (s: string, c: string) => s.split(c).length - 1;
  for (;;) {
    const last = url.at(-1);
    if (!last) return url;
    const unopened = (open: string, close: string) => last === close && count(url, open) < count(url, close);
    if (".,;:!?'\"".includes(last) || unopened("(", ")") || unopened("[", "]")) url = url.slice(0, -1);
    else return url;
  }
}

/** What the find bar says of its matches. */
export function findLabel(query: string, index: number, count: number) {
  if (!query) return "";
  if (count === 0) return "No matches";
  return index >= 0 ? `${index + 1} of ${count}` : `${count} found`;
}

/** Whether find should tell cases apart: only when what's sought has capitals, as alacritty did. */
export function smartCase(query: string) {
  return query !== query.toLowerCase();
}

export type KeyAction =
  | "copy"
  | "paste"
  | "find"
  | "find-next"
  | "find-previous"
  /** For the app: xterm leaves it, and it bubbles to the window's shortcuts. */
  | "app"
  /** For the shell, and no one else: Tab, Ctrl and a letter off the Mac. */
  | "shell"
  /** xterm's to handle as it does. */
  | "default";

interface Key {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/**
 * Where a key pressed in the terminal goes. On the Mac, ⌘ keys are the app's
 * but for copy, paste and find. Elsewhere the app's shortcuts are on Ctrl,
 * which the shell needs too (Ctrl C, L, R, W…): Ctrl and a letter goes to the
 * shell, copy and paste are Ctrl Shift C and V, and find is Ctrl Shift F, as
 * Windows Terminal has it.
 */
export function keyAction(e: Key, mac: boolean): KeyAction {
  const letter = e.key.length === 1 ? e.key.toLowerCase() : "";
  // The launcher opens over a terminal on Ctrl Shift K, anywhere.
  if (e.ctrlKey && e.shiftKey && !e.metaKey && letter === "k") return "app";
  if (e.key === "Tab") return e.metaKey || e.ctrlKey || e.altKey ? "app" : "shell";
  // Ctrl and a digit or punctuation (Ctrl ` , = -) are the app's; Ctrl [ and the like still reach the shell.
  if (e.ctrlKey && !e.altKey && /^[0-9`,=.\-]$/.test(e.key)) return "app";
  if (mac) {
    if (!e.metaKey) return "default";
    if (e.ctrlKey || e.altKey) return "app";
    if (letter === "c" && !e.shiftKey) return "copy";
    if (letter === "v" && !e.shiftKey) return "paste";
    if (letter === "f" && !e.shiftKey) return "find";
    if (letter === "g") return e.shiftKey ? "find-previous" : "find-next";
    return "app";
  }
  if (e.ctrlKey && e.shiftKey && !e.altKey) {
    if (letter === "c") return "copy";
    if (letter === "v") return "paste";
    if (letter === "f") return "find";
    if (letter) return "app";
  }
  if (e.metaKey) return "app";
  if (e.ctrlKey && !e.altKey && /^[a-z]$/.test(letter)) return "shell";
  return "default";
}

/** Whether a link click should open it: with ⌘ on the Mac, Ctrl elsewhere. */
export function opensLink(e: { metaKey: boolean; ctrlKey: boolean }, mac: boolean) {
  return mac ? e.metaKey : e.ctrlKey;
}
