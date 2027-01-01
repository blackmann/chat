// The composer's text input, on CodeMirror (already bundled for the editor):
// the text holds an object character per chip, a state field keeps the chips
// in step with edits, undo and redo, and each chip's character is drawn as an
// atomic pill, so the caret, selection and deletion take it whole, and input
// methods, word moves and soft wrapping are CodeMirror's own.
import { history, historyKeymap, invertedEffects, redo, standardKeymap, undo } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, MapMode, Prec, StateEffect, StateField, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import { Decoration, drawSelection, EditorView, keymap, placeholder, WidgetType, type Command, type DecorationSet, type KeyBinding } from "@codemirror/view";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Icon } from "../ui";
import { chipGlyph, commandEnd, nextWord, OBJ, prevWord, strip, type Chip, type Draft } from "./doc";

/** A chip at the object character at `pos`. */
export interface Placed {
  pos: number;
  chip: Chip;
}

/** Chips put in with a transaction, at their characters in the new text. */
export const addChips = StateEffect.define<Placed[]>({
  map: (placed, mapping) => placed.map((p) => ({ pos: mapping.mapPos(p.pos, 1), chip: p.chip })),
});

const placements = (text: string, chips: Chip[], offset = 0): Placed[] => {
  const out: Placed[] = [];
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === OBJ && n < chips.length) out.push({ pos: offset + i, chip: chips[n++] });
  return out;
};

/** The chips, in order, each on an object character. */
export const chipField = StateField.define<readonly Placed[]>({
  create: () => [],
  update(value, tr) {
    let next: Placed[] = [];
    if (tr.docChanged) {
      for (const p of value) {
        // Gone when its character is.
        const pos = tr.changes.mapPos(p.pos, 1, MapMode.TrackAfter);
        if (pos !== null) next.push({ pos, chip: p.chip });
      }
    } else next = [...value];
    let added = false;
    for (const e of tr.effects) if (e.is(addChips)) (next = next.concat(e.value)), (added = true);
    if (!added && !tr.docChanged) return value;
    const doc = tr.state.doc;
    const seen = new Set<number>();
    return next
      .filter((p) => p.pos >= 0 && p.pos < doc.length && doc.sliceString(p.pos, p.pos + 1) === OBJ && !seen.has(p.pos) && seen.add(p.pos))
      .sort((a, b) => a.pos - b.pos);
  },
});

/** Undo brings back the chips an edit took out; redo then takes them again. */
const invertChips = invertedEffects.of((tr) => {
  const gone = tr.startState.field(chipField).filter((p) => tr.changes.mapPos(p.pos, 1, MapMode.TrackAfter) === null);
  return gone.length ? [addChips.of(gone)] : [];
});

/** Object characters only come in with their chips: typed or pasted ones are dropped. */
const noForgedChips = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.isUserEvent("undo") || tr.isUserEvent("redo") || tr.effects.some((e) => e.is(addChips))) return tr;
  let forged = false;
  tr.changes.iterChanges((_a, _b, _c, _d, text) => void (forged ||= text.toString().includes(OBJ)));
  if (!forged) return tr;
  const changes: { from: number; to: number; insert: string }[] = [];
  tr.changes.iterChanges((from, to, _c, _d, text) => changes.push({ from, to, insert: text.toString().replaceAll(OBJ, "") }));
  return { changes, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: tr.scrollIntoView };
});

// ── Drawing ───────────────────────────────────────────────────────────────

const roots = new WeakMap<HTMLElement, Root>();

class ChipWidget extends WidgetType {
  constructor(
    readonly chip: Chip,
    readonly selected: boolean,
  ) {
    super();
  }
  eq(other: ChipWidget) {
    return other.chip === this.chip && other.selected === this.selected;
  }
  toDOM() {
    const element = document.createElement("span");
    element.className = "composer-chip";
    if (this.selected) element.dataset.selected = "";
    element.setAttribute("aria-label", this.chip.label);
    const icon = document.createElement("span");
    icon.className = "composer-chip-icon";
    const label = document.createElement("span");
    label.className = "composer-chip-label";
    label.textContent = this.chip.label;
    element.append(icon, label);
    const root = createRoot(icon);
    // The icon's box is sized in CSS, so the chip's width is right before React draws into it.
    root.render(createElement(Icon, { name: chipGlyph(this.chip.icon), size: 12 }));
    roots.set(icon, root);
    return element;
  }
  destroy(element: HTMLElement) {
    const icon = element.firstElementChild as HTMLElement | null;
    const root = icon && roots.get(icon);
    // React may be in the middle of drawing.
    if (root) queueMicrotask(() => root.unmount());
  }
  // Presses on a chip place the caret by it, as on text.
  ignoreEvent() {
    return false;
  }
}

/** Each chip's pill, marked while it's in the selection. */
const chipDecorations = StateField.define<DecorationSet>({
  create: (state) => drawChips(state),
  update: (value, tr) => (tr.docChanged || tr.selection || tr.effects.some((e) => e.is(addChips)) ? drawChips(tr.state) : value),
  provide: (field) => [EditorView.decorations.from(field), EditorView.atomicRanges.of((view) => view.state.field(field))],
});

function drawChips(state: EditorState): DecorationSet {
  const sel = state.selection.main;
  return Decoration.set(
    state.field(chipField).map((p) => Decoration.replace({ widget: new ChipWidget(p.chip, !sel.empty && sel.from <= p.pos && p.pos + 1 <= sel.to) }).range(p.pos, p.pos + 1)),
  );
}

/** The slash commands on offer, so one typed at the start is tinted. */
export const setCommands = StateEffect.define<readonly string[]>();
const commandsField = StateField.define<readonly string[]>({
  create: () => [],
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setCommands) ? e.value : v), value),
});
const commandMark = Decoration.mark({ class: "composer-command" });
const commandTint = EditorView.decorations.compute(["doc", commandsField], (state) => {
  const end = commandEnd(state.doc.sliceString(0, 200), state.field(commandsField));
  return end ? Decoration.set([commandMark.range(0, Math.min(end, state.doc.length))]) : Decoration.none;
});

// ── Reading and writing ───────────────────────────────────────────────────

/** The draft: its text, an object character per chip, and the chips. */
export function draftOf(state: EditorState): Draft {
  const placed = state.field(chipField);
  const doc = state.doc.toString();
  if (placed.length === doc.split(OBJ).length - 1) return { text: doc, chips: placed.map((p) => p.chip) };
  // A stray object character without a chip isn't sent.
  const at = new Set(placed.map((p) => p.pos));
  let text = "";
  for (let i = 0; i < doc.length; i++) if (doc[i] !== OBJ || at.has(i)) text += doc[i];
  return { text, chips: placed.map((p) => p.chip) };
}

/** Put `content` in place of `from..to` (the selection by default), the caret after it. */
export function replaceSpec(state: EditorState, content: Draft, from = state.selection.main.from, to = state.selection.main.to, userEvent = "input"): TransactionSpec {
  const text = content.text.replace(/\r\n?/g, "\n");
  return {
    changes: { from, to, insert: text },
    effects: content.chips.length ? addChips.of(placements(text, content.chips, from)) : [],
    selection: EditorSelection.cursor(from + text.length),
    scrollIntoView: true,
    userEvent,
  };
}

export const insertPlain = (view: EditorView, text: string, userEvent = "input.paste") => view.dispatch(replaceSpec(view.state, { text: strip(text), chips: [] }, undefined, undefined, userEvent));

// ── Keys ──────────────────────────────────────────────────────────────────

/** What the composer's keys do beyond editing, asked of its owner each time. */
export interface Hooks {
  /** Enter: pick in an open menu, else send. */
  enter(): boolean;
  /** ↑ and ↓ in an open menu. */
  step(delta: 1 | -1): boolean;
  /** Tab picks in an open menu. */
  tab(): boolean;
  /** Escape: close a menu, else stop a running turn. */
  escape(): boolean;
  copy(view: EditorView, event: ClipboardEvent, cut: boolean): boolean;
  paste(view: EditorView, event: ClipboardEvent): boolean;
  contextMenu(view: EditorView, event: MouseEvent): boolean;
}

// Word moves where a chip is a word to itself (doc.rs's prev_word/next_word).
const byWord =
  (forward: boolean, extend: boolean): Command =>
  (view) => {
    const text = view.state.doc.toString();
    view.dispatch(
      view.state.changeByRange((range) => {
        const to = forward ? nextWord(text, range.head) : prevWord(text, range.head);
        return { range: extend ? EditorSelection.range(range.anchor, to) : EditorSelection.cursor(to), changes: [] };
      }),
      { scrollIntoView: true, userEvent: "select" },
    );
    return true;
  };
const deleteWord =
  (forward: boolean): Command =>
  (view) => {
    const range = view.state.selection.main;
    const text = view.state.doc.toString();
    const [from, to] = range.empty ? (forward ? [range.head, nextWord(text, range.head)] : [prevWord(text, range.head), range.head]) : [range.from, range.to];
    if (from === to) return false;
    view.dispatch({ changes: { from, to }, selection: EditorSelection.cursor(from), scrollIntoView: true, userEvent: forward ? "delete.forward" : "delete.backward" });
    return true;
  };

const newline: Command = (view) => {
  view.dispatch(view.state.replaceSelection("\n"), { scrollIntoView: true, userEvent: "input" });
  return true;
};

function keys(hooks: () => Hooks): KeyBinding[] {
  return [
    // Keys an input method is composing with are its own.
    { key: "Enter", run: (view) => !view.composing && hooks().enter() },
    { key: "Shift-Enter", run: newline },
    { key: "ArrowDown", run: (view) => !view.composing && hooks().step(1) },
    { key: "ArrowUp", run: (view) => !view.composing && hooks().step(-1) },
    { key: "Tab", run: (view) => !view.composing && hooks().tab() },
    { key: "Escape", run: (view) => !view.composing && hooks().escape() },
    { mac: "Alt-ArrowLeft", win: "Ctrl-ArrowLeft", linux: "Ctrl-ArrowLeft", run: byWord(false, false), shift: byWord(false, true) },
    { mac: "Alt-ArrowRight", win: "Ctrl-ArrowRight", linux: "Ctrl-ArrowRight", run: byWord(true, false), shift: byWord(true, true) },
    { mac: "Alt-Backspace", win: "Ctrl-Backspace", linux: "Ctrl-Backspace", run: deleteWord(false) },
    { mac: "Alt-Delete", win: "Ctrl-Delete", linux: "Ctrl-Delete", run: deleteWord(true) },
    { key: "Mod-z", run: undo, preventDefault: true },
    { key: "Mod-Shift-z", run: redo, preventDefault: true },
    { win: "Ctrl-y", linux: "Ctrl-y", run: redo, preventDefault: true },
  ];
}

/** Typing joins the step before it, except that each word typed is a step of its own. */
function joinToEvent(tr: Transaction, adjacent: boolean): boolean {
  if (!adjacent) return false;
  if (!tr.isUserEvent("input.type")) return true;
  let breaks = false;
  tr.changes.iterChanges((from, _to, _f, _t, text) => {
    const first = text.sliceString(0, 1);
    const before = tr.startState.doc.sliceString(Math.max(0, from - 1), from);
    if (first && !/\s/.test(first) && /\s/.test(before)) breaks = true;
  });
  return !breaks;
}

export interface Setup {
  hooks: () => Hooks;
  placeholder: Compartment;
  placeholderText: string;
}

/** Everything the composer's state is made with; one set per composer, reused as drafts come and go. */
export function extensions({ hooks, placeholder: slot, placeholderText }: Setup): Extension {
  return [
    chipField,
    chipDecorations,
    invertChips,
    noForgedChips,
    commandsField,
    commandTint,
    history({ newGroupDelay: 1000, joinToEvent }),
    drawSelection({ cursorBlinkRate: 1060 }),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ "aria-label": "Message", spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
    slot.of(placeholder(placeholderText)),
    Prec.highest(keymap.of(keys(hooks))),
    keymap.of([...standardKeymap.filter((b) => b.key !== "Enter"), ...historyKeymap]),
    EditorView.domEventHandlers({
      copy: (event, view) => hooks().copy(view, event, false),
      cut: (event, view) => hooks().copy(view, event, true),
      paste: (event, view) => hooks().paste(view, event),
      contextmenu: (event, view) => hooks().contextMenu(view, event),
    }),
  ];
}

/** A state for `draft`, the caret at its end unless `selection` says otherwise. */
export function stateFor(draft: Draft, ext: Extension, selection?: { anchor: number; head: number }): EditorState {
  const text = draft.text;
  const len = text.length;
  const clamp = (n: number) => Math.max(0, Math.min(len, n));
  return EditorState.create({
    doc: text,
    selection: selection ? EditorSelection.single(clamp(selection.anchor), clamp(selection.head)) : EditorSelection.cursor(len),
    extensions: [ext, chipField.init(() => placements(text, draft.chips))],
  });
}
