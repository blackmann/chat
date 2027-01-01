// What the ⌘ K panel lists and in what order (launcher.rs): with nothing
// typed, the open tabs, the threads touched last and every command, under
// headings; typing ranks them all together with the projects, preferring
// runs and word starts. `#` searches the project's symbols, `@` the file's.
import type { IconName } from "../ui";

/** Rows the panel lists at most once something is typed. */
export const SHOWN = 40;
/** Threads offered with nothing typed. */
export const RECENT_THREADS = 6;

export type Mode = { kind: "everything"; query: string } | { kind: "workspace"; query: string } | { kind: "file"; query: string };

/** What the box is searching, by the first character typed. */
export function mode(value: string): Mode {
  const v = value.trimStart();
  if (v.startsWith("#")) return { kind: "workspace", query: v.slice(1).trim() };
  if (v.startsWith("@")) return { kind: "file", query: v.slice(1).trim() };
  return { kind: "everything", query: v };
}

/** The query as it's matched: lowercase, without spaces. */
export const normalize = (query: string) => [...query.toLowerCase()].filter((c) => !/\s/.test(c)).join("");

const alnum = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

/**
 * How well `query` (normalized) fits `text`: its characters in order,
 * scoring runs, word starts and a match at the very start; null when they
 * aren't all there.
 */
export function score(query: string, text: string): number | null {
  if (!query) return 0;
  const chars = [...text.toLowerCase()];
  let total = 0;
  let last = -2;
  let from = 0;
  for (const q of query) {
    let i = from;
    while (i < chars.length && chars[i] !== q) i++;
    if (i >= chars.length) return null;
    if (i === last + 1) total += 8;
    if (i === 0 || !alnum(chars[i - 1])) total += 10;
    last = i;
    from = i + 1;
  }
  if (chars.join("").startsWith(query)) total += 30;
  return total - Math.trunc(chars.length / 8);
}

export type Section = "Open tabs" | "Recent threads" | "Commands" | "Projects";

export interface Item<T = unknown> {
  icon: IconName;
  /** A file's own icon, by its path, in place of `icon`. */
  file?: string;
  name: string;
  detail: string;
  /** A binding to show at the far right. */
  keys?: string;
  section: Section;
  target: T;
}

export interface Sources<T> {
  tabs: Item<T>[];
  /** With when each was last active (ms), any order. */
  threads: (Item<T> & { activeAt: number | null })[];
  commands: Item<T>[];
  projects: Item<T>[];
}

/** Everything the panel offers for `typed`, best first. */
export function items<T>(sources: Sources<T>, typed: string): Item<T>[] {
  const query = normalize(typed);
  const threads = [...sources.threads].sort((a, b) => (b.activeAt ?? -Infinity) - (a.activeAt ?? -Infinity));
  const all: Item<T>[] = [...sources.tabs, ...(query ? threads : threads.slice(0, RECENT_THREADS)), ...sources.commands];
  if (!query) return all;
  all.push(...sources.projects);
  const ranked: [number, number, Item<T>][] = [];
  all.forEach((item, i) => {
    const s = score(query, item.name);
    if (s != null) ranked.push([s, i, item]);
  });
  // Stable: on a tie, the order above (tabs, threads, commands) holds.
  ranked.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  return ranked.slice(0, SHOWN).map(([, , item]) => item);
}

/** Which symbols to list for `typed`, best first, as indexes into `names`. */
export function rankSymbols(names: string[], typed: string, inFile: boolean): number[] {
  const query = normalize(typed);
  const ranked: [number, number][] = [];
  names.forEach((name, i) => {
    const s = score(query, name);
    // A server's fuzzy match may be looser than ours: keep its finds, after ours.
    if (s != null) ranked.push([s, i]);
    else if (!inFile) ranked.push([-Infinity, i]);
  });
  if (query) ranked.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  return ranked.map(([, i]) => i);
}

const KINDS: Record<number, string> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "variant",
  23: "struct",
  24: "event",
  25: "operator",
  26: "type parameter",
};

export const kindName = (kind: number) => KINDS[kind] ?? "symbol";

/**
 * A symbol kind's mark and colour, alike for kinds alike: callables blue,
 * types amber, contracts green, enums orange, constants pink, values rose.
 */
export function kindLook(kind: number): [IconName, string] {
  switch (kind) {
    case 12:
    case 6:
    case 9:
    case 25:
      return ["square-function", "var(--blue)"];
    case 5:
    case 23:
    case 19:
      return ["package", "var(--amber)"];
    case 11:
      return ["diamond", "var(--green)"];
    case 26:
      return ["type-param", "var(--green)"];
    case 10:
      return ["list", "var(--orange)"];
    case 22:
      return ["circle-dot", "var(--orange)"];
    case 14:
    case 15:
    case 16:
    case 17:
    case 21:
      return ["pi", "var(--pink)"];
    case 8:
    case 7:
    case 20:
    case 24:
      return ["tag", "var(--rose)"];
    case 13:
    case 18:
      return ["variable", "var(--rose)"];
    case 2:
    case 3:
    case 4:
      return ["braces", "var(--muted)"];
    case 1:
      return ["file-code", "var(--muted)"];
    default:
      return ["tag", "var(--muted)"];
  }
}

/** "function in Foo · src/a.rs:12", or with only the line in the file's own list. */
export function symbolDetail(kind: number, container: string | null, line: number, where: string | null): string {
  const place = where ? `${where}:${line + 1}` : `${line + 1}`;
  return container ? `${kindName(kind)} in ${container} · ${place}` : `${kindName(kind)} · ${place}`;
}

/** The app's commands as the panel names them, by the registry's ids, in its order. */
export const LAUNCHER_COMMANDS: { id: string; title: string; icon: IconName }[] = [
  { id: "new_thread", title: "New Thread", icon: "compose" },
  { id: "open_terminal", title: "Open Terminal", icon: "terminal" },
  { id: "open_browser", title: "Open Browser", icon: "globe" },
  { id: "find_in_files", title: "Go to File", icon: "search" },
  { id: "go_to_symbol", title: "Go to Symbol", icon: "braces" },
  { id: "go_to_symbol_in_file", title: "Go to Symbol in File", icon: "braces" },
  { id: "find_in_thread", title: "Find in Thread", icon: "search" },
  { id: "add_project", title: "Add Project", icon: "folder-plus" },
  { id: "show_context", title: "Show Context", icon: "gauge" },
  { id: "show_changes", title: "Show Changes", icon: "file-diff" },
  { id: "show_files", title: "Show Files", icon: "files" },
  { id: "toggle_threads", title: "Toggle Threads Sidebar", icon: "panel-left" },
  { id: "toggle_side", title: "Toggle Side Panel", icon: "panel-right" },
  { id: "word_wrap", title: "Toggle Word Wrap", icon: "file-text" },
  { id: "next_tab", title: "Next Tab", icon: "chevron-right" },
  { id: "previous_tab", title: "Previous Tab", icon: "chevron-left" },
  { id: "close_tab", title: "Close Tab", icon: "x" },
  { id: "go_back", title: "Go Back", icon: "arrow-left" },
  { id: "go_forward", title: "Go Forward", icon: "arrow-right" },
  { id: "preferences", title: "Preferences", icon: "settings" },
  { id: "quit", title: "Quit", icon: "x" },
];
