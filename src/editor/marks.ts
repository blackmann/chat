import { StateEffect, StateField, type EditorState, type Extension, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { DRAWINGS } from "../ui/glyphs";
import { ago, columnsBefore, indentStep, occurrences } from "./text";
import type { BlameEntry } from "./types";

/*
 * What the editor draws over the text: the picked symbol's other uses, the
 * ⌘-hover link, lines a link jumped to, blame after the cursor's line, and
 * indent guides.
 */

// ── The picked symbol ───────────────────────────────────────────────────────

export interface SymbolMark {
  word: string;
  /** Which pick this is, so a late reply for an earlier one is dropped. */
  id: number;
  /** Where a server says it's used, as offsets; until then the word is matched as text. */
  server: { from: number; to: number; write: boolean }[] | null;
}

export const setSymbol = StateEffect.define<SymbolMark | null>();
/** The word under the pointer while ⌘ is held, when it leads somewhere. */
export const setLink = StateEffect.define<{ from: number; to: number } | null>();

export const symbolField = StateField.define<SymbolMark | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setSymbol)) value = effect.value;
    // The server's ranges were for the old text; the word still matches.
    return value?.server && tr.docChanged ? { ...value, server: null } : value;
  },
});

export const linkField = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setLink)) value = effect.value;
    return tr.docChanged ? null : value;
  },
});

const READ = Decoration.mark({ class: "cm-sym" });
const WRITE = Decoration.mark({ class: "cm-sym cm-sym-write" });
const LINK = Decoration.mark({ class: "cm-link" });

function symbolMarks(view: EditorView): DecorationSet {
  const { state } = view;
  const mark = state.field(symbolField);
  const link = state.field(linkField);
  const marks: Range<Decoration>[] = [];
  if (mark?.server) {
    for (const { from, to, write } of mark.server) {
      if (to <= state.doc.length && from < to) marks.push((write ? WRITE : READ).range(from, to));
    }
  } else if (mark) {
    for (const { from, to } of view.visibleRanges) {
      for (let pos = from; pos <= to; ) {
        const line = state.doc.lineAt(pos);
        for (const found of occurrences(line.text, mark.word)) marks.push(READ.range(line.from + found.from, line.from + found.to));
        pos = line.to + 1;
      }
    }
  }
  if (link && link.to <= state.doc.length) marks.push(LINK.range(link.from, link.to));
  return Decoration.set(marks, true);
}

export const symbolHighlights: Extension = [
  symbolField,
  linkField,
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = symbolMarks(view);
      }
      update(update: ViewUpdate) {
        const changed = update.startState.field(symbolField) !== update.state.field(symbolField) || update.startState.field(linkField) !== update.state.field(linkField);
        if (changed || update.docChanged || update.viewportChanged) this.decorations = symbolMarks(update.view);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  ),
];

// ── Lines a link jumped to ──────────────────────────────────────────────────

/** How long a flash holds, then fades: the old app's 0.7s and 0.8s. */
export const FLASH_MS = 1500;

export const setFlash = StateEffect.define<{ from: number; to: number; id: number } | null>();

export const flashField = StateField.define<{ from: number; to: number; id: number } | null>({
  create: () => null,
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setFlash) ? e.value : v), value),
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const flash = state.field(field);
      if (!flash) return Decoration.none;
      // Alternating names restart the animation when lines flash again.
      const line = Decoration.line({ class: `cm-flash cm-flash-${flash.id % 2}` });
      const marks = [];
      for (let n = flash.from; n <= Math.min(flash.to, state.doc.lines); n++) marks.push(line.range(state.doc.line(n).from));
      return Decoration.set(marks);
    }),
});

// ── Blame ───────────────────────────────────────────────────────────────────

export interface BlameConfig {
  lookup: ((line: number) => BlameEntry | null) | null;
  /** Off, or while there are unsaved edits, when blame's lines no longer match. */
  shown: boolean;
}

export const setBlame = StateEffect.define<BlameConfig>();

const blameConfig = StateField.define<BlameConfig>({
  create: () => ({ lookup: null, shown: false }),
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setBlame) ? e.value : v), value),
});

const svg = (name: keyof typeof DRAWINGS, size: number) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${DRAWINGS[name].body}</svg>`;

export interface BlameHooks {
  onEnter: (entry: BlameEntry, at: { x: number; y: number }) => void;
  onLeave: () => void;
}

class BlameNote extends WidgetType {
  constructor(
    readonly entry: BlameEntry,
    readonly hooks: () => BlameHooks,
  ) {
    super();
  }
  eq(other: BlameNote) {
    return other.entry.sha === this.entry.sha && other.entry.time === this.entry.time && other.entry.author === this.entry.author;
  }
  toDOM() {
    const note = document.createElement("span");
    note.className = "cm-blame";
    const { entry } = this;
    const who = entry.committed ? `${entry.author}, ${ago(Date.now() / 1000 - entry.time)}` : "You, not committed yet";
    note.innerHTML = svg("branch", 12);
    note.append(who);
    note.addEventListener("pointerenter", (e) => this.hooks().onEnter(entry, { x: e.clientX, y: e.clientY }));
    note.addEventListener("pointerleave", () => this.hooks().onLeave());
    return note;
  }
  ignoreEvent() {
    return true;
  }
}

function blameNote(state: EditorState, hooks: () => BlameHooks): DecorationSet {
  const { lookup, shown } = state.field(blameConfig);
  if (!shown || !lookup) return Decoration.none;
  const line = state.doc.lineAt(state.selection.main.head);
  const entry = lookup(line.number);
  if (!entry) return Decoration.none;
  return Decoration.set([Decoration.widget({ widget: new BlameNote(entry, hooks), side: 1 }).range(line.to)]);
}

export function blame(hooks: () => BlameHooks): Extension {
  return [blameConfig, EditorView.decorations.compute([blameConfig, "selection", "doc"], (state) => blameNote(state, hooks))];
}

// ── Indent guides ───────────────────────────────────────────────────────────

/** How far to look past blank lines for the code they're between. */
const REACH = 50;

function guideMarks(view: EditorView, step: number): DecorationSet {
  const { state } = view;
  const tab = state.tabSize;
  const indentOf = (n: number) => columnsBefore(state.doc.line(n).text, tab);
  // Blank lines go as deep as the shallower of the lines around them.
  const nearest = (from: number, dir: number) => {
    for (let n = from + dir, seen = 0; n > 0 && n <= state.doc.lines && seen < REACH; n += dir, seen++) {
      const indent = indentOf(n);
      if (indent !== null) return indent;
    }
    return 0;
  };
  const marks: Range<Decoration>[] = [];
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (line.number <= last) continue;
      last = line.number;
      const indent = indentOf(line.number) ?? Math.min(nearest(line.number, -1), nearest(line.number, 1));
      const count = Math.ceil(indent / step);
      if (count === 0) continue;
      marks.push(Decoration.line({ class: "cm-guides", attributes: { style: `--guides: ${count}; --guide-step: ${step}ch` } }).range(line.from));
    }
  }
  return Decoration.set(marks);
}

/** The text's indent step, from its first lines. */
const stepOf = (state: EditorState) => {
  const lines: string[] = [];
  for (const line of state.doc.iterLines(1, Math.min(state.doc.lines, 2000) + 1)) lines.push(line);
  return indentStep(lines, state.tabSize);
};

/** Thin lines down the code at each step of indentation. */
export const indentGuides: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    step: number;
    constructor(view: EditorView) {
      this.step = stepOf(view.state);
      this.decorations = guideMarks(view, this.step);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.startState.tabSize !== update.state.tabSize) this.step = stepOf(update.state);
      if (update.docChanged || update.viewportChanged || update.startState.tabSize !== update.state.tabSize) this.decorations = guideMarks(update.view, this.step);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
