// What runs inside the app's webview: a small library the harness installs on
// first use (as `window.__e2e`), so tests drive the interface through its own
// DOM — events dispatched in the page, never the OS's mouse or keyboard.
// Written as one self-contained function: it's sent as text.

export function pageLib() {
  const w = window as any;
  if (w.__e2e) return;

  // The app runs behind other apps (CHAT_NO_FOCUS), so the document never has
  // the system's focus; views that ask (CodeMirror's `hasFocus`, which the
  // composer's menus go by) are told it does, as when the window is in front.
  document.hasFocus = () => true;

  // The clipboard the app reads and writes is kept in the page, so the
  // system's is never touched: the clipboard plugin's commands are answered
  // at the `fetch` Tauri's IPC goes through and never reach the backend, and
  // the webview's own `navigator.clipboard` is stood in for too.
  w.__clip = "";
  const realFetch = window.fetch.bind(window);
  const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json", "Tauri-Response": "ok" } });
  window.fetch = (input: any, init?: any) => {
    const url = decodeURIComponent(typeof input === "string" ? input : (input?.url ?? String(input)));
    if (url.startsWith("ipc://") && url.includes("plugin:clipboard-manager|")) {
      if (url.endsWith("write_text")) {
        const body = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body);
        w.__clip = JSON.parse(body || "{}").text ?? "";
        return Promise.resolve(answer(null));
      }
      if (url.endsWith("read_text")) return Promise.resolve(answer(w.__clip));
      return Promise.reject(new Error(`the stand-in clipboard has no ${url}`));
    }
    return realFetch(input, init);
  };
  try {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => Promise.resolve(void (w.__clip = String(text))),
        readText: () => Promise.resolve(w.__clip),
        write: () => Promise.resolve(),
        read: () => Promise.resolve([]),
      },
    });
  } catch {
    // Not replaceable here: the plugin's stand-in above still holds.
  }

  const KEYS: Record<string, [string, string, number]> = {
    enter: ["Enter", "Enter", 13],
    escape: ["Escape", "Escape", 27],
    esc: ["Escape", "Escape", 27],
    tab: ["Tab", "Tab", 9],
    backspace: ["Backspace", "Backspace", 8],
    delete: ["Delete", "Delete", 46],
    space: [" ", "Space", 32],
    up: ["ArrowUp", "ArrowUp", 38],
    down: ["ArrowDown", "ArrowDown", 40],
    left: ["ArrowLeft", "ArrowLeft", 37],
    right: ["ArrowRight", "ArrowRight", 39],
    home: ["Home", "Home", 36],
    end: ["End", "End", 35],
    pageup: ["PageUp", "PageUp", 33],
    pagedown: ["PageDown", "PageDown", 34],
    "`": ["`", "Backquote", 192],
    ",": [",", "Comma", 188],
    ".": [".", "Period", 190],
    "/": ["/", "Slash", 191],
    "[": ["[", "BracketLeft", 219],
    "]": ["]", "BracketRight", 221],
    "-": ["-", "Minus", 189],
    "=": ["=", "Equal", 187],
    "\\": ["\\", "Backslash", 220],
  };

  const lib = {
    results: {} as Record<string, unknown>,

    /** An element from a selector, or a selector and the text it must hold
     *  (the smallest such element wins), or the element itself. */
    find(target: any, text?: string): HTMLElement | null {
      if (target instanceof Element) return target as HTMLElement;
      if (text == null) return document.querySelector<HTMLElement>(target);
      let best: HTMLElement | null = null;
      for (const el of document.querySelectorAll<HTMLElement>(target)) {
        if (!(el.textContent ?? "").includes(text)) continue;
        if (!best || best.contains(el)) best = el;
      }
      return best;
    },

    need(target: any, text?: string): HTMLElement {
      const el = lib.find(target, text);
      if (!el) throw new Error(`nothing matches ${target}${text == null ? "" : ` with text ${JSON.stringify(text)}`}`);
      return el;
    },

    /** Drawn, with a size, and not hidden by an ancestor. */
    visible(target: any, text?: string): boolean {
      const el = lib.find(target, text);
      if (!el || !el.isConnected) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && !el.closest("[hidden]");
    },

    at(el: Element, fx = 0.5, fy = 0.5) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width * fx;
      const y = r.top + r.height * fy;
      return { clientX: x, clientY: y, screenX: x, screenY: y, pageX: x, pageY: y };
    },

    mouse(el: Element, type: string, init: MouseEventInit = {}) {
      const base = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, buttons: type.endsWith("down") ? 1 : 0, ...lib.at(el), ...init };
      const event = type.startsWith("pointer")
        ? new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, ...base })
        : new MouseEvent(type, base);
      return el.dispatchEvent(event);
    },

    /** A click as the browser sends one: press, release, click. */
    click(target: any, text?: string, init: MouseEventInit = {}) {
      const el = lib.need(target, text);
      el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      lib.mouse(el, "pointerdown", init);
      // A press the page cancels (to keep a selection, say) doesn't move the focus.
      const pressed = lib.mouse(el, "mousedown", init);
      if (pressed && typeof (el as any).focus === "function" && el.matches("input, textarea, select, button, [tabindex], [contenteditable]")) el.focus();
      lib.mouse(el, "pointerup", init);
      lib.mouse(el, "mouseup", init);
      lib.mouse(el, "click", { detail: 1, ...init });
    },

    dblclick(target: any, text?: string, init: MouseEventInit = {}) {
      const el = lib.need(target, text);
      lib.click(el, undefined, init);
      lib.click(el, undefined, { detail: 2, ...init });
      lib.mouse(el, "dblclick", { detail: 2, ...init });
    },

    /** The secondary button: what opens a context menu. */
    rightClick(target: any, text?: string, init: MouseEventInit = {}) {
      const el = lib.need(target, text);
      el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      const right = { button: 2, buttons: 2, ...init };
      lib.mouse(el, "pointerdown", right);
      lib.mouse(el, "mousedown", right);
      lib.mouse(el, "contextmenu", right);
      lib.mouse(el, "pointerup", right);
      lib.mouse(el, "mouseup", right);
    },

    /** The pointer arriving over an element (React's enter and leave come from over and out). */
    hover(target: any, text?: string, init: MouseEventInit = {}) {
      const el = lib.need(target, text);
      for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]) {
        lib.mouse(el, type, { bubbles: !type.endsWith("enter"), ...init });
      }
    },

    unhover(target: any, text?: string) {
      const el = lib.need(target, text);
      for (const type of ["pointerout", "pointerleave", "mouseout", "mouseleave"]) {
        lib.mouse(el, type, { bubbles: !type.endsWith("leave"), relatedTarget: document.body });
      }
    },

    /** Set an input's or textarea's value the way typing does, so React hears it. */
    fill(target: any, value: string) {
      const el = lib.need(target) as HTMLInputElement | HTMLTextAreaElement;
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    },

    /** The CodeMirror view an element belongs to (the composer, an editor, the commit box). */
    cm(target: any): any {
      const el = lib.need(target);
      const content = el.matches(".cm-content") ? el : (el.querySelector(".cm-content") ?? el.closest(".cm-editor")?.querySelector(".cm-content"));
      const found = (content as any)?.cmView ?? (content as any)?.cmTile;
      const view = found?.view ?? found?.rootView?.view ?? found?.root?.view;
      if (!view) throw new Error(`no CodeMirror view at ${target}`);
      return view;
    },

    cmText(target: any): string {
      return lib.cm(target).state.doc.toString();
    },

    /** Type into a CodeMirror view as input does: at the selection, through its input handlers. */
    cmType(target: any, text: string) {
      const view = lib.cm(target);
      view.focus();
      for (const ch of text) {
        const { from, to } = view.state.selection.main;
        const handled = view.state.facet(view.constructor.inputHandler).some((h: any) => h(view, from, to, ch, () => view.state.update({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type" })));
        if (!handled) view.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type", scrollIntoView: true });
      }
    },

    /** Replace a CodeMirror view's whole text. */
    cmSet(target: any, text: string) {
      const view = lib.cm(target);
      view.focus();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent: "input.type" });
    },

    /** A key press: "cmd+shift+k", "escape", "a". Goes to `target`, or whatever has focus. */
    key(combo: string, target?: any) {
      const parts = combo.split("+");
      let name = parts.pop()!;
      if (name === "" && combo.endsWith("+")) name = "+";
      const mods = new Set(parts.map((p) => p.toLowerCase()));
      const shift = mods.has("shift");
      const known = KEYS[name.toLowerCase()];
      let key: string, code: string, keyCode: number;
      if (known) [key, code, keyCode] = known;
      else if (/^[a-z]$/i.test(name)) {
        key = shift ? name.toUpperCase() : name.toLowerCase();
        code = "Key" + name.toUpperCase();
        keyCode = name.toUpperCase().charCodeAt(0);
      } else if (/^[0-9]$/.test(name)) {
        key = name;
        code = "Digit" + name;
        keyCode = name.charCodeAt(0);
      } else if (/^f[0-9]+$/i.test(name)) {
        key = code = name.toUpperCase();
        keyCode = 111 + Number(name.slice(1));
      } else {
        key = name;
        code = "";
        keyCode = name.charCodeAt(0);
      }
      const el: Element = target ? lib.need(target) : (document.activeElement ?? document.body);
      const init: KeyboardEventInit = {
        key,
        code,
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        metaKey: mods.has("cmd") || mods.has("meta"),
        ctrlKey: mods.has("ctrl"),
        altKey: mods.has("alt") || mods.has("option"),
        shiftKey: shift,
      };
      const make = (type: string) => {
        const event = new KeyboardEvent(type, init);
        Object.defineProperty(event, "keyCode", { get: () => keyCode });
        Object.defineProperty(event, "which", { get: () => keyCode });
        return event;
      };
      const went = el.dispatchEvent(make("keydown"));
      el.dispatchEvent(make("keyup"));
      return went;
    },

    /** Select a stretch of text inside an element, as a drag across it would, and say so. */
    selectText(target: any, needle: string): boolean {
      const root = lib.need(target);
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const selection = getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        const parent = node.parentElement!;
        document.dispatchEvent(new Event("selectionchange"));
        lib.mouse(parent, "pointerup");
        lib.mouse(parent, "mouseup");
        return true;
      }
      return false;
    },

    /** Call a backend command as the interface does. */
    invoke(command: string, args?: Record<string, unknown>) {
      return w.__TAURI_INTERNALS__.invoke(command, args);
    },

    texts(selector: string): string[] {
      return [...document.querySelectorAll<HTMLElement>(selector)].map((e) => (e.textContent ?? "").trim());
    },
  };
  w.__e2e = lib;
}

/** The library's shape, for test code passed to `page.eval`. */
export type PageLib = {
  results: Record<string, unknown>;
  find(target: string | Element, text?: string): HTMLElement | null;
  need(target: string | Element, text?: string): HTMLElement;
  visible(target: string | Element, text?: string): boolean;
  mouse(el: Element, type: string, init?: MouseEventInit): boolean;
  click(target: string | Element, text?: string, init?: MouseEventInit): void;
  dblclick(target: string | Element, text?: string, init?: MouseEventInit): void;
  rightClick(target: string | Element, text?: string, init?: MouseEventInit): void;
  hover(target: string | Element, text?: string, init?: MouseEventInit): void;
  unhover(target: string | Element, text?: string): void;
  fill(target: string | Element, value: string): void;
  cm(target: string | Element): any;
  cmText(target: string | Element): string;
  cmType(target: string | Element, text: string): void;
  cmSet(target: string | Element, text: string): void;
  key(combo: string, target?: string | Element): boolean;
  selectText(target: string | Element, needle: string): boolean;
  invoke(command: string, args?: Record<string, unknown>): Promise<any>;
  texts(selector: string): string[];
};
