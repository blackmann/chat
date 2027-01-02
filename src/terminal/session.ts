/*
 * A terminal's screen and its shell, kept by id for as long as its tab is
 * open: a view that unmounts (another project, another tab) only takes the
 * screen off the page, so coming back is instant and nothing is lost.
 */
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type FontWeight, type ILink, type ILinkProvider } from "@xterm/xterm";
import { isMac } from "../ui/keys";
import { ackTerminal, killTerminal, openTerminal, resizeTerminal, writeTerminal } from "./api";
import { findColors, keyAction, opensLink, paste, rowHeight, smartCase, theme, toHex, trimUrl, URL_PATTERN, type Colors } from "./logic";

export interface Fonts {
  family?: string;
  size?: number;
  weight?: string | number;
}

export interface FindState {
  open: boolean;
  query: string;
  index: number;
  count: number;
}

export interface SessionState {
  /** The shell's exit code, once it's ended. */
  exit: number | null;
  /** Couldn't start the shell. */
  error: string | null;
  title: string;
  find: FindState;
}

/** A URL up to, not including, punctuation that ends a sentence; `trimUrl` settles the brackets. */
const LINK = new RegExp(URL_PATTERN.source + `(?<![.,;:!?'"])`);

const sessions = new Map<string, TerminalSession>();

/** The screen and shell for tab `id`, made the first time it's asked for. */
export function terminalSession(id: string, cwd: string) {
  let session = sessions.get(id);
  if (!session) sessions.set(id, (session = new TerminalSession(id, cwd)));
  return session;
}

/** Ends tab `id`'s shell and forgets its screen, as the tab closes. */
export function disposeTerminal(id: string) {
  const session = sessions.get(id);
  if (session) session.dispose();
  else void killTerminal(id).catch(() => {});
}

/** The app's colours where `element` is, which may pin its own scheme. */
function colorsAt(element: HTMLElement): Colors {
  const probe = document.createElement("span");
  probe.style.display = "none";
  element.append(probe);
  const read = (name: string) => {
    probe.style.color = `var(${name})`;
    return toHex(getComputedStyle(probe).color);
  };
  const colors = { code: read("--code"), background: read("--background"), selected: read("--selected"), amber: read("--amber") };
  probe.remove();
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colors.background.slice(at, at + 2), 16));
  return { ...colors, dark: 0.299 * r + 0.587 * g + 0.114 * b < 128 };
}

// Follow the system's scheme, and the app pinning one on <html>.
const restyle = () => sessions.forEach((session) => session.restyle());
if (typeof window !== "undefined") {
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", restyle);
  new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
}

/**
 * Opens `term` with its cells measured on the page. xterm prefers an
 * OffscreenCanvas, where WebKit can't see the fonts installed on the Mac: it
 * measured a stand-in's wider letters, and spaced the real ones out to match.
 * Without one it measures an element instead.
 */
function openMeasuringOnPage(term: Terminal, element: HTMLElement) {
  const scope = globalThis as { OffscreenCanvas?: unknown };
  const canvas = scope.OffscreenCanvas;
  scope.OffscreenCanvas = undefined;
  try {
    term.open(element);
  } finally {
    scope.OffscreenCanvas = canvas;
  }
}

export class TerminalSession {
  readonly term: Terminal;
  /** Moves between the views that show it; xterm draws inside. */
  readonly element = document.createElement("div");
  state: SessionState = { exit: null, error: null, title: "", find: { open: false, query: "", index: -1, count: 0 } };
  private readonly fit = new FitAddon();
  private readonly search = new SearchAddon({ highlightLimit: 2000 });
  private readonly listeners = new Set<() => void>();
  private colors: Colors | null = null;
  private fonts: Fonts = {};
  private started = false;
  /** Writing what the shell printed before: its questions were answered then. */
  private replaying = false;
  private host: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private frame = 0;
  /** The view's find bar, for ⌘ F, ⌘ G and ⌘ ⇧ G pressed in the screen. */
  onFindKey: ((action: "find" | "find-next" | "find-previous") => void) | null = null;

  constructor(
    readonly id: string,
    readonly cwd: string,
  ) {
    this.element.className = "terminal-screen";
    this.term = new Terminal({
      allowProposedApi: true,
      scrollback: 10_000,
      cursorBlink: false,
      cursorStyle: "block",
      cursorInactiveStyle: "block",
      drawBoldTextInBrightColors: false,
      // Option is Meta, as the GPUI terminal had it: ⌥ B sends ESC b, for the shell's word motions.
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      // The app turns those into text itself, below, with ⌘ V as the GPUI terminal did.
      ignoreBracketedPasteMode: false,
      linkHandler: {
        // Links a program marks itself (OSC 8).
        activate: (event, text) => {
          if (opensLink(event, isMac)) void openUrl(text).catch(() => {});
        },
        allowNonHttpProtocols: true,
      },
    });
    this.term.loadAddon(this.fit);
    this.term.loadAddon(this.search);
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.trackLinks();
    this.term.loadAddon(
      new WebLinksAddon(
        (event, uri) => {
          if (opensLink(event, isMac)) void openUrl(trimUrl(uri)).catch(() => {});
        },
        { urlRegex: LINK },
      ),
    );
    this.term.attachCustomKeyEventHandler((event) => this.key(event));
    this.term.onData((data) => this.input(data));
    this.term.onBinary((data) => this.input(Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff)));
    this.term.onResize(({ cols, rows }) => {
      if (this.started) void resizeTerminal(this.id, cols, rows).catch(() => {});
    });
    this.term.onTitleChange((title) => this.set({ title: title.trim() }));
    this.search.onDidChangeResults(({ resultIndex, resultCount }) => this.set({ find: { ...this.state.find, index: resultIndex, count: resultCount } }));
    // The GPUI terminal had no menu of its own, and the webview's is no use here.
    this.element.addEventListener("contextmenu", (event) => event.preventDefault());
  }

  private linkKey = false;
  private hovered: ILink | null = null;

  /** Whether ⌘ (Ctrl off the Mac) is held: only then is the link under the pointer underlined. */
  setLinkKey(on: boolean) {
    if (this.linkKey === on) return;
    this.linkKey = on;
    this.markLink();
  }

  private markLink() {
    const marks = this.hovered?.decorations;
    if (!marks) return;
    marks.underline = this.linkKey;
    marks.pointerCursor = this.linkKey;
  }

  /** Links found in the text come through here, so their underline follows the key rather than the pointer alone. */
  private trackLinks() {
    const register = this.term.registerLinkProvider.bind(this.term);
    this.term.registerLinkProvider = (provider: ILinkProvider) =>
      register({
        provideLinks: (line, callback) =>
          provider.provideLinks(line, (links) => {
            for (const link of links ?? []) {
              const { hover, leave } = link;
              link.decorations = { underline: this.linkKey, pointerCursor: this.linkKey };
              link.hover = (event, text) => {
                this.hovered = link;
                // xterm reads the marks before this runs: set again, they follow the key as it is now.
                this.markLink();
                hover?.call(link, event, text);
              };
              link.leave = (event, text) => {
                if (this.hovered === link) this.hovered = null;
                leave?.call(link, event, text);
              };
            }
            callback(links);
          }),
      });
  }

  /** For useSyncExternalStore: the same function every render. */
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<SessionState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }

  /** Shows the screen in `host`, starting the shell the first time. Returns what takes it off again. */
  attach(host: HTMLElement) {
    this.host = host;
    host.append(this.element);
    if (!this.term.element) openMeasuringOnPage(this.term, this.element);
    this.restyle();
    this.refit();
    this.observer = new ResizeObserver(() => {
      cancelAnimationFrame(this.frame);
      this.frame = requestAnimationFrame(() => this.refit());
    });
    this.observer.observe(host);
    if (!this.started) void this.start();
    return () => {
      cancelAnimationFrame(this.frame);
      this.observer?.disconnect();
      this.observer = null;
      if (this.host === host) this.host = null;
      this.element.remove();
    };
  }

  private async start() {
    this.started = true;
    const { cols, rows } = this.term;
    try {
      await openTerminal(this.id, this.cwd, { cols, rows }, {
        onReplay: (bytes) => {
          this.replaying = true;
          this.term.write(bytes, () => (this.replaying = false));
        },
        onOutput: (bytes) => this.term.write(bytes, () => void ackTerminal(this.id, bytes.length).catch(() => {})),
        // Waits its turn, so nothing prints after the end.
        onExit: (code) => this.term.write("", () => this.set({ exit: code })),
      });
      // It may have been fitted to another size while starting.
      if (this.term.cols !== cols || this.term.rows !== rows) void resizeTerminal(this.id, this.term.cols, this.term.rows).catch(() => {});
    } catch (reason) {
      this.set({ error: String(reason) });
    }
  }

  private input(data: string | Uint8Array) {
    if (this.replaying || this.state.exit !== null || this.state.error) return;
    void writeTerminal(this.id, data).catch(() => {});
  }

  /** Whether xterm should handle the key: false leaves it to the app, or to what's done here. */
  private key(event: KeyboardEvent) {
    const action = keyAction(event, isMac);
    if (event.type !== "keydown") return action !== "app" && !["copy", "paste", "find", "find-next", "find-previous"].includes(action);
    switch (action) {
      case "copy": {
        const text = this.term.getSelection();
        if (text) void writeText(text).catch(() => {});
        event.preventDefault();
        return false;
      }
      case "paste":
        event.preventDefault();
        void this.paste();
        return false;
      case "find":
      case "find-next":
      case "find-previous":
        event.preventDefault();
        this.onFindKey?.(action);
        return false;
      case "app":
        return false;
      case "shell":
        // Tab stays here rather than moving focus, and Ctrl and a letter doesn't reach the app's shortcuts.
        event.stopPropagation();
        return true;
      default:
        return true;
    }
  }

  async paste() {
    const text = await readText().catch(() => "");
    if (!text || this.state.exit !== null) return;
    this.term.scrollToBottom();
    this.term.clearSelection();
    this.input(paste(text, this.term.modes.bracketedPasteMode));
  }

  private refit() {
    const host = this.host;
    if (!host || host.clientWidth === 0 || host.clientHeight === 0) return;
    this.fit.fit();
  }

  focus() {
    this.term.focus();
  }

  setFonts(fonts: Fonts) {
    this.fonts = fonts;
    this.restyle();
  }

  /** Colours and fonts, from the app's settings where the screen is. */
  restyle() {
    const at = this.host ?? document.documentElement;
    if (!at.isConnected) return;
    const style = getComputedStyle(at);
    const size = this.fonts.size ?? (parseFloat(style.getPropertyValue("--terminal-size")) || 12);
    const family = this.fonts.family ?? (style.getPropertyValue("--terminal-font").trim() || "monospace");
    const weight = (this.fonts.weight ?? (style.getPropertyValue("--mono-weight").trim() || "normal")) as FontWeight;
    const { options } = this.term;
    const lineHeight = rowHeight(size) / size;
    if (options.fontSize !== size || options.fontFamily !== family || options.fontWeight !== weight || options.lineHeight !== lineHeight) {
      Object.assign(options, { fontSize: size, fontFamily: family, fontWeight: weight, lineHeight });
      this.refit();
    }
    const colors = colorsAt(at);
    if (JSON.stringify(colors) === JSON.stringify(this.colors)) return;
    this.colors = colors;
    options.theme = theme(colors);
    if (this.state.find.open && this.state.find.query) this.find(this.state.find.query, false);
  }

  // ── Find ──────────────────────────────────────────────────────────────

  openFind() {
    if (!this.state.find.open) this.set({ find: { open: true, query: this.state.find.query, index: -1, count: 0 } });
    if (this.state.find.query) this.find(this.state.find.query, false);
  }

  closeFind() {
    this.search.clearDecorations();
    this.set({ find: { ...this.state.find, open: false, index: -1, count: 0 } });
    this.focus();
  }

  private searchOptions(query: string): ISearchOptions {
    return { caseSensitive: smartCase(query), decorations: this.colors ? findColors(this.colors) : undefined };
  }

  /** Finds `query` afresh: the most recent match, at the bottom, is lit. */
  setQuery(query: string) {
    this.set({ find: { ...this.state.find, query } });
    if (!query) {
      this.search.clearDecorations();
      this.term.clearSelection();
      this.set({ find: { ...this.state.find, index: -1, count: 0 } });
      return;
    }
    this.term.clearSelection();
    this.find(query, false);
  }

  /** Steps to the next match down, or up, wrapping at the ends. */
  step(forward: boolean) {
    const { query } = this.state.find;
    if (query) this.find(query, forward);
  }

  private find(query: string, forward: boolean) {
    if (forward) this.search.findNext(query, this.searchOptions(query));
    else this.search.findPrevious(query, this.searchOptions(query));
  }

  dispose() {
    sessions.delete(this.id);
    this.listeners.clear();
    this.observer?.disconnect();
    if (this.started) void killTerminal(this.id).catch(() => {});
    this.term.dispose();
    this.element.remove();
  }
}
