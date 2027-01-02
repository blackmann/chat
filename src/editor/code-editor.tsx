import { defaultKeymap, history, historyKeymap, indentWithTab, selectAll } from "@codemirror/commands";
import { indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { getSearchQuery, openSearchPanel, search, searchKeymap, searchPanelOpen } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ContextMenu, type MenuEntry } from "../ui";
import { isMac, menuKeys } from "../ui/keys";
import { BlameCardBody, FloatingCard, HoverCardBody } from "./cards";
import { changeBars, setBase } from "./changes";
import "./editor.css";
import { FindBar, hiddenPanel } from "./find-bar";
import { codeHighlighter } from "./highlight";
import { languageFor, loadLanguage } from "./languages";
import { blame, FLASH_MS, flashField, indentGuides, linkField, setBlame, setFlash, setLink, setSymbol, symbolField, symbolHighlights } from "./marks";
import { pickedField, pickGutter, rangeOf, setPicked } from "./pick";
import { roundedSelection } from "./selection";
import { DEFAULT_TAB_WIDTH, hardTabs, wordAt } from "./text";
import type { BlameEntry, LineRange, Position, SymbolHighlight, TextSelection } from "./types";
import { useCard } from "./use-card";

/*
 * The file tab's editor: CodeMirror, with what the GPUI app's file pane drew
 * around the code. A gutter for picking lines to add to the chat; Git's
 * change bars, whose click shows the lines a change replaced; blame after the
 * cursor's line; the clicked symbol's other uses; ⌘-click to a definition,
 * ⌘⇧-click for references, and hover cards, through whatever language server
 * the parent wires in; a right-click menu; and find.
 *
 * Saving is the parent's: it hears every change, ⌘ S and blur.
 */

/** How long the pointer rests on a word before asking the server about it. */
const HOVER_DELAY = 450;
/** And on a blame note before its commit shows. */
const BLAME_DELAY = 300;

export interface CodeEditorHandle {
  focus(): void;
  /** Scroll line `line` (1-based) to the middle, leaving the cursor. */
  scrollToLine(line: number): void;
  /** Put the cursor on `lines`' first line, centre it, and flash the lines amber (unless `flash` is false). */
  revealLines(lines: LineRange, flash?: boolean): void;
  getSelection(): TextSelection | null;
  /** Replace the text (reloaded from disk), keeping the caret's line and column where they still exist. */
  setValue(text: string): void;
  readonly view: EditorView | null;
}

export interface CodeEditorProps {
  ref?: Ref<CodeEditorHandle>;
  /** Picks the grammar, and keys the editor's state. */
  path: string;
  /** The text to show. A value that differs from the editor's replaces it, keeping the caret. */
  value: string;
  onChange?: (text: string) => void;
  onSave?: () => void;
  onBlur?: () => void;
  readOnly?: boolean;
  tabWidth?: number;
  /** Indent guides; on by default. */
  guides?: boolean;
  /** Soft wrap; off by default. */
  wrap?: boolean;

  /** Picked lines, when the parent holds them; otherwise the editor does. */
  picked?: LineRange | null;
  onPickLines?: (lines: LineRange | null) => void;
  /** The `+` atop picked lines: add them to the chat. */
  onAddPicked?: (lines: LineRange) => void;
  onCursorLine?: (line: number) => void;

  /** HEAD's text, for change bars; null or absent when untracked. */
  gitBase?: string | null;
  /** Who last changed a line (1-based). */
  blame?: (line: number) => BlameEntry | null;
  showBlame?: boolean;
  /** Unsaved edits: blame no longer lines up, so it hides. */
  dirty?: boolean;
  onOpenCommit?: (sha: string) => void;

  /** Where the symbol at `pos` is used, from a language server. */
  highlights?: (pos: Position) => Promise<SymbolHighlight[] | null>;
  /** Whether there's a definition to go to from `pos`: ⌘-hover underlines it. */
  definition?: (pos: Position) => Promise<boolean>;
  onDefinition?: (pos: Position) => void;
  onReferences?: (pos: Position) => void;
  /** A server's hover for `pos`, as Markdown. */
  hover?: (pos: Position) => Promise<string | null>;
  /** The app's Markdown renderer, for hover docs; a small one is used without it. */
  renderMarkdown?: (text: string) => ReactNode;

  /** ⌘ L, or Comment in the menu, on a selection. */
  onComment?: (selection: TextSelection) => void;
  onCopyLink?: (lines: LineRange) => void;
  onCopyPermalink?: (lines: LineRange) => void;
  readClipboard?: () => Promise<string>;
  writeClipboard?: (text: string) => void | Promise<void>;
  className?: string;
}

const positionOf = (state: EditorState, offset: number): Position => {
  const line = state.doc.lineAt(offset);
  return { offset, line: line.number - 1, character: offset - line.from };
};

const offsetOf = (state: EditorState, p: { line: number; character: number }) => {
  if (p.line < 0 || p.line >= state.doc.lines) return null;
  const line = state.doc.line(p.line + 1);
  return Math.min(line.to, line.from + p.character);
};

/** The character under the pointer, not the gap nearest it. */
function offsetAt(view: EditorView, x: number, y: number): number | null {
  const pos = view.posAtCoords({ x, y }, false);
  const line = view.state.doc.lineAt(pos);
  const box = view.coordsAtPos(pos, 1);
  if (box && x < box.left && pos > line.from) return pos - 1;
  return pos;
}

/** The word at `offset`, as offsets. */
function wordRange(state: EditorState, offset: number) {
  const line = state.doc.lineAt(offset);
  const word = wordAt(line.text, offset - line.from);
  return word ? { from: line.from + word.from, to: line.from + word.to, text: line.text.slice(word.from, word.to) } : null;
}

const isMod = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);
/** ⌘ alone (with or without ⇧): ⌥ or ⌃ with it means something else. */
const isLinkMod = (e: MouseEvent) => isMod(e) && !e.altKey && !(isMac ? e.ctrlKey : e.metaKey);

function tabExtension(text: string, width: number) {
  return [EditorState.tabSize.of(width), indentUnit.of(hardTabs(text) ? "\t" : " ".repeat(width))];
}

function selectionOf(state: EditorState): TextSelection | null {
  const { from, to } = state.selection.main;
  if (from === to) return null;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(Math.max(from, to - 1)).number;
  return { from, to, lines: { from: first, to: last }, text: state.sliceDoc(from, to) };
}

export function CodeEditor(props: CodeEditorProps) {
  const { ref, path, value, readOnly = false, tabWidth = DEFAULT_TAB_WIDTH, guides = true, wrap = false, className = "" } = props;
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;
  // The text last heard from or given to the editor, so the parent handing it back does nothing.
  const known = useRef(value);
  const slots = useRef({ language: new Compartment(), tab: new Compartment(), wrap: new Compartment(), guides: new Compartment(), readOnly: new Compartment() });
  const [findOpen, setFindOpen] = useState(false);
  const [findVersion, setFindVersion] = useState(0);
  const [findFocus, setFindFocus] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; lines: LineRange } | null>(null);
  const hoverCard = useCard<{ markdown: string }>(HOVER_DELAY);
  const blameCard = useCard<BlameEntry>(BLAME_DELAY);
  const cards = useRef({ hoverCard, blameCard });
  cards.current = { hoverCard, blameCard };
  const flashTimer = useRef(0);
  const symbolSeq = useRef(0);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  const write = (text: string) => {
    const given = latest.current.writeClipboard;
    if (given) void given(text);
    else void navigator.clipboard?.writeText(text);
  };

  // ── Made once per mount ───────────────────────────────────────────────────
  useLayoutEffect(() => {
    const s = slots.current;
    const p = () => latest.current;

    /** Ask the server where the picked word is used, and tint those instead. */
    const askHighlights = (v: EditorView, offset: number, id: number) => {
      const ask = p().highlights;
      if (!ask) return;
      void ask(positionOf(v.state, offset)).then((found) => {
        const mark = v.state.field(symbolField);
        if (!found || !mark || mark.id !== id) return;
        const server = found.flatMap((h) => {
          const from = offsetOf(v.state, h.from);
          const to = offsetOf(v.state, h.to);
          return from === null || to === null ? [] : [{ from, to, write: !!h.write }];
        });
        v.dispatch({ effects: setSymbol.of({ ...mark, server }) });
      });
    };

    /** ⌘ over a word: underline it when the server can go to its definition. */
    let linkAsked: string | null = null;
    const checkLink = (v: EditorView, x: number, y: number, held: boolean) => {
      const offset = held ? offsetAt(v, x, y) : null;
      const word = offset === null ? null : wordRange(v.state, offset);
      const current = v.state.field(linkField);
      if (!word || !p().definition) {
        linkAsked = null;
        if (current) v.dispatch({ effects: setLink.of(null) });
        v.dom.classList.remove("cm-linking");
        return;
      }
      if (current && current.from === word.from && current.to === word.to) return;
      const key = `${word.from}:${word.to}`;
      if (linkAsked === key) return;
      linkAsked = key;
      if (current) v.dispatch({ effects: setLink.of(null) });
      v.dom.classList.remove("cm-linking");
      void p().definition!(positionOf(v.state, word.from)).then((found) => {
        if (!found || linkAsked !== key) return;
        v.dispatch({ effects: setLink.of({ from: word.from, to: word.to }) });
        v.dom.classList.add("cm-linking");
      });
    };

    const clearMarks = (v: EditorView) => {
      if (searchPanelOpen(v.state)) return false;
      if (v.state.field(symbolField)) {
        v.dispatch({ effects: setSymbol.of(null) });
        return true;
      }
      if (v.state.field(pickedField)) {
        v.dispatch({ effects: setPicked.of(null) });
        return true;
      }
      return false;
    };

    const comment = (v: EditorView) => {
      // Lines picked in the gutter come first, as they do for the window's Add to Chat.
      const picked = v.state.field(pickedField);
      if (picked && p().onAddPicked) {
        p().onAddPicked!(rangeOf(picked));
        return true;
      }
      const selection = selectionOf(v.state);
      if (!selection || !p().onComment) return false;
      p().onComment!(selection);
      return true;
    };

    const openFind = (v: EditorView) => {
      if (!searchPanelOpen(v.state)) openSearchPanel(v);
      setFindFocus((n) => n + 1);
      return true;
    };

    const extensions: Extension = [
      pickGutter(() => ({ onChange: (lines) => p().onPickLines?.(lines), onAdd: (lines) => p().onAddPicked?.(lines) })),
      lineNumbers(),
      changeBars(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      roundedSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      // ⌘-click is for definitions; ⌥-click adds a cursor, and ⌥⇧-drag a block.
      EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
      rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey && e.button === 0 }),
      crosshairCursor({ key: "Alt" }),
      indentOnInput(),
      syntaxHighlighting(codeHighlighter),
      search({ top: true, createPanel: hiddenPanel }),
      symbolHighlights,
      flashField,
      blame(() => ({
        onEnter: (entry, at) => cards.current.blameCard.want(entry.sha, at, () => entry),
        onLeave: () => cards.current.blameCard.leave(),
      })),
      s.language.of([]),
      s.tab.of(tabExtension(value, tabWidth)),
      s.wrap.of(wrap ? EditorView.lineWrapping : []),
      s.guides.of(guides ? indentGuides : []),
      s.readOnly.of([EditorState.readOnly.of(readOnly)]),
      keymap.of([
        { key: "Mod-s", run: () => (p().onSave?.(), true), preventDefault: true },
        { key: "Mod-l", run: comment, preventDefault: true },
        { key: "Mod-f", run: openFind, preventDefault: true },
        { key: "Escape", run: clearMarks },
        ...searchKeymap.filter((b) => b.key !== "Mod-f"),
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab,
      ]),
      EditorView.contentAttributes.of({ autocorrect: "off", autocapitalize: "off", spellcheck: "false" }),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const text = update.state.doc.toString();
          known.current = text;
          p().onChange?.(text);
        }
        if (update.selectionSet || update.docChanged) {
          const line = update.state.doc.lineAt(update.state.selection.main.head).number;
          if (line !== update.startState.doc.lineAt(Math.min(update.startState.selection.main.head, update.startState.doc.length)).number || update.docChanged) p().onCursorLine?.(line);
        }
        const open = searchPanelOpen(update.state);
        if (open !== searchPanelOpen(update.startState)) setFindOpen(open);
        if (open && (update.docChanged || update.selectionSet || getSearchQuery(update.state) !== getSearchQuery(update.startState))) setFindVersion((n) => n + 1);
        if (update.focusChanged && !update.view.hasFocus) p().onBlur?.();
      }),
      EditorView.domEventHandlers({
        mousedown(event, v) {
          cards.current.hoverCard.hide();
          if (event.button !== 0) return false;
          const offset = offsetAt(v, event.clientX, event.clientY);
          if (offset === null) return false;
          if (isLinkMod(event)) {
            // The cursor stays put; the server takes it from here.
            event.preventDefault();
            const word = wordRange(v.state, offset);
            const at = positionOf(v.state, word?.from ?? offset);
            if (event.shiftKey) p().onReferences?.(at);
            else p().onDefinition?.(at);
            return true;
          }
          if (event.altKey || event.shiftKey) return false;
          // A plain click lets picked lines go, and picks the word under it;
          // a double click selects a word, it doesn't pick a new one.
          const effects = [];
          if (v.state.field(pickedField)) effects.push(setPicked.of(null));
          if (event.detail < 2) {
            const word = wordRange(v.state, offset);
            const id = ++symbolSeq.current;
            effects.push(setSymbol.of(word ? { word: word.text, id, server: null } : null));
            if (word) queueMicrotask(() => askHighlights(v, word.from, id));
          }
          if (effects.length) v.dispatch({ effects });
          return false;
        },
        mousemove(event, v) {
          pointer.current = { x: event.clientX, y: event.clientY };
          if (event.buttons) return false;
          checkLink(v, event.clientX, event.clientY, isLinkMod(event));
          const offset = offsetAt(v, event.clientX, event.clientY);
          const word = offset === null ? null : wordRange(v.state, offset);
          const ask = p().hover;
          if (!word || !ask) {
            cards.current.hoverCard.leave();
            return false;
          }
          const at = { x: event.clientX, y: event.clientY };
          cards.current.hoverCard.want(`${word.from}:${word.to}:${v.state.doc.length}`, at, async () => {
            const markdown = await ask(positionOf(v.state, word.from));
            return markdown?.trim() ? { markdown } : null;
          });
          return false;
        },
        mouseleave(_, v) {
          pointer.current = null;
          cards.current.hoverCard.leave();
          checkLink(v, 0, 0, false);
          return false;
        },
        keydown(event, v) {
          if ((event.key === "Meta" || event.key === "Control") && pointer.current) checkLink(v, pointer.current.x, pointer.current.y, isMod(event));
          return false;
        },
        keyup(event, v) {
          if (event.key === "Meta" || event.key === "Control") checkLink(v, 0, 0, false);
          return false;
        },
        contextmenu(event, v) {
          event.preventDefault();
          const offset = offsetAt(v, event.clientX, event.clientY);
          const row = offset === null ? v.state.doc.lineAt(v.state.selection.main.head).number : v.state.doc.lineAt(offset).number;
          // The lines picked, when the press is on them; else this one.
          const picked = v.state.field(pickedField);
          const range = picked && row >= rangeOf(picked).from && row <= rangeOf(picked).to ? rangeOf(picked) : { from: row, to: row };
          setMenu({ x: event.clientX, y: event.clientY, lines: range });
          return true;
        },
      }),
    ];

    const made = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions }) });
    setView(made);
    // ⌘ released away from the editor still ends a link.
    const keyup = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") checkLink(made, 0, 0, false);
    };
    window.addEventListener("keyup", keyup);
    return () => {
      window.removeEventListener("keyup", keyup);
      window.clearTimeout(flashTimer.current);
      made.destroy();
      setView(null);
    };
  }, []);

  // ── Following the props ───────────────────────────────────────────────────
  useEffect(() => {
    if (!view) return;
    const description = languageFor(path);
    const slot = slots.current.language;
    if (!description) {
      view.dispatch({ effects: slot.reconfigure([]) });
      return;
    }
    let current = true;
    void loadLanguage(description).then((support) => {
      if (current) view.dispatch({ effects: slot.reconfigure(support) });
    });
    return () => {
      current = false;
    };
  }, [view, path]);

  useEffect(() => {
    if (!view || value === known.current) return;
    setText(view, value);
  }, [view, value]);

  useEffect(() => {
    view?.dispatch({ effects: slots.current.tab.reconfigure(tabExtension(view.state.doc.toString(), tabWidth)) });
  }, [view, tabWidth]);
  useEffect(() => {
    view?.dispatch({ effects: slots.current.wrap.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [view, wrap]);
  useEffect(() => {
    view?.dispatch({ effects: slots.current.guides.reconfigure(guides ? indentGuides : []) });
  }, [view, guides]);
  useEffect(() => {
    view?.dispatch({ effects: slots.current.readOnly.reconfigure([EditorState.readOnly.of(readOnly)]) });
  }, [view, readOnly]);
  useEffect(() => {
    view?.dispatch({ effects: setBase.of(props.gitBase ?? null) });
  }, [view, props.gitBase]);
  useEffect(() => {
    view?.dispatch({ effects: setBlame.of({ lookup: props.blame ?? null, shown: !!props.showBlame && !props.dirty }) });
    if (!props.showBlame || props.dirty) blameCard.hide();
  }, [view, props.blame, props.showBlame, props.dirty]);
  useEffect(() => {
    if (!view || props.picked === undefined) return;
    const now = view.state.field(pickedField);
    const want = props.picked;
    const same = now && want ? rangeOf(now).from === want.from && rangeOf(now).to === want.to : !now && !want;
    if (!same) view.dispatch({ effects: setPicked.of(want ? { anchor: want.from, head: want.to } : null) });
  }, [view, props.picked?.from, props.picked?.to, props.picked === null]);

  const setText = (v: EditorView, text: string) => {
    known.current = text;
    const head = v.state.selection.main.head;
    const line = v.state.doc.lineAt(head);
    const column = head - line.from;
    const doc = v.state.toText(text);
    const at = doc.line(Math.min(line.number, doc.lines));
    v.dispatch({
      changes: { from: 0, to: v.state.doc.length, insert: doc },
      selection: EditorSelection.cursor(Math.min(at.from + column, at.to)),
      effects: slots.current.tab.reconfigure(tabExtension(text, tabWidth)),
    });
  };

  useImperativeHandle(
    ref,
    () => ({
      focus: () => view?.focus(),
      scrollToLine(line) {
        if (!view) return;
        const at = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines))).from;
        view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "center" }) });
      },
      revealLines(lines, flash = true) {
        if (!view) return;
        const { doc } = view.state;
        const from = Math.max(1, Math.min(lines.from, doc.lines));
        const to = Math.max(from, Math.min(lines.to, doc.lines));
        const at = doc.line(from).from;
        const id = Date.now();
        view.dispatch({
          selection: { anchor: at },
          effects: [EditorView.scrollIntoView(at, { y: "center" }), ...(flash ? [setFlash.of({ from, to, id })] : [])],
        });
        if (flash) {
          window.clearTimeout(flashTimer.current);
          flashTimer.current = window.setTimeout(() => view.dispatch({ effects: setFlash.of(null) }), FLASH_MS);
        }
      },
      getSelection: () => (view ? selectionOf(view.state) : null),
      setValue: (text) => view && setText(view, text),
      get view() {
        return view;
      },
    }),
    [view, tabWidth],
  );

  const menuEntries = (): MenuEntry[] => {
    if (!view || !menu) return [];
    const selection = selectionOf(view.state);
    const p = latest.current;
    const act = (run: () => void) => () => {
      view.focus();
      run();
    };
    const entries: MenuEntry[] = [];
    if (p.onComment && selection) {
      entries.push({ label: "Comment", icon: "message", shortcut: menuKeys("secondary-l"), onSelect: act(() => p.onComment!(selection)) }, "separator");
    }
    entries.push(
      {
        label: "Cut",
        shortcut: menuKeys("secondary-x"),
        disabled: !selection || readOnly,
        onSelect: act(() => {
          write(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to));
          view.dispatch(view.state.replaceSelection(""));
        }),
      },
      { label: "Copy", shortcut: menuKeys("secondary-c"), disabled: !selection, onSelect: act(() => selection && write(selection.text)) },
      {
        label: "Paste",
        shortcut: menuKeys("secondary-v"),
        disabled: readOnly,
        onSelect: act(() => {
          const read = p.readClipboard ?? (() => navigator.clipboard.readText());
          void read().then((text) => text && view.dispatch(view.state.replaceSelection(text)));
        }),
      },
      "separator",
      { label: "Select All", shortcut: menuKeys("secondary-a"), onSelect: act(() => selectAll(view)) },
    );
    if (p.onCopyLink || p.onCopyPermalink) {
      const one = menu.lines.from === menu.lines.to;
      entries.push("separator");
      if (p.onCopyLink) entries.push({ label: one ? "Copy link to line" : "Copy link to lines", icon: "link", onSelect: () => p.onCopyLink!(menu.lines) });
      if (p.onCopyPermalink) entries.push({ label: one ? "Copy permalink to line" : "Copy permalink to lines", icon: "commit", onSelect: () => p.onCopyPermalink!(menu.lines) });
    }
    return entries;
  };

  return (
    <div className={`code-editor ${className}`}>
      <div ref={host} className="code-editor-host" />
      {view && findOpen && <FindBar view={view} version={findVersion} focusKey={findFocus} />}
      <ContextMenu at={menu} entries={menuEntries} width={220} onClose={() => setMenu(null)} />
      {hoverCard.card && (
        <FloatingCard at={hoverCard.card.at} offset={{ x: 0, y: 18 }} className="hover-card" onEnter={hoverCard.enterCard} onLeave={hoverCard.leaveCard}>
          <HoverCardBody markdown={hoverCard.card.value.markdown} lang={path} renderMarkdown={props.renderMarkdown} />
        </FloatingCard>
      )}
      {blameCard.card && (
        <FloatingCard at={blameCard.card.at} offset={{ x: -12, y: 14 }} className="blame-card" onEnter={blameCard.enterCard} onLeave={blameCard.leaveCard}>
          <BlameCardBody
            entry={blameCard.card.value}
            onCopy={write}
            onOpenCommit={
              props.onOpenCommit &&
              ((sha) => {
                blameCard.hide();
                props.onOpenCommit!(sha);
              })
            }
          />
        </FloatingCard>
      )}
    </div>
  );
}
