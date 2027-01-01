import { language as languageFacet } from "@codemirror/language";
import { StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, gutter, GutterMarker, gutterWidgetClass, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { hunkMarks, lineHunks, lineMarks, splitLines, type Hunk, type Mark } from "./diff";
import { highlightLines, type LineSpans } from "./highlight";
import { attachTip } from "./tip";

/*
 * Git's change bars, between the line numbers and the code: green for added
 * lines, amber for changed ones, and a red notch where lines were removed. A
 * click on a change that replaced or removed lines shows them inline above
 * it, in red, as rows that take room but aren't text.
 */

/** How long typing pauses before the bars catch up with the text. */
const SYNC_DELAY = 150;

interface Changes {
  /** HEAD's text, or null when the file isn't tracked. */
  base: string | null;
  hunks: Hunk[];
  marks: (Mark | null)[];
  /** The changes showing their old lines, by their first new line (0-based). */
  open: ReadonlySet<number>;
}

export const setBase = StateEffect.define<string | null>();
const setDiff = StateEffect.define<{ hunks: Hunk[]; marks: (Mark | null)[] }>();
export const toggleHunk = StateEffect.define<number>();

function compute(base: string | null, state: EditorState) {
  if (base === null) return { hunks: [], marks: [] };
  const text = state.doc.toString();
  return { hunks: lineHunks(base, text), marks: lineMarks(base, text) };
}

export const changesField = StateField.define<Changes>({
  create: () => ({ base: null, hunks: [], marks: [], open: new Set() }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setBase)) value = { ...value, base: effect.value, ...compute(effect.value, tr.state) };
      else if (effect.is(setDiff)) {
        // Open changes that are gone, or no longer replace anything, close.
        const open = new Set([...value.open].filter((start) => effect.value.hunks.some((h) => h.new.from === start && h.old.to > h.old.from)));
        value = { ...value, ...effect.value, open };
      } else if (effect.is(toggleHunk)) {
        const open = new Set(value.open);
        if (!open.delete(effect.value)) open.add(effect.value);
        value = { ...value, open };
      }
    }
    return value;
  },
});

/** Bring the bars up to the text a moment after typing stops. */
const follow = ViewPlugin.fromClass(
  class {
    timer = 0;
    constructor(readonly view: EditorView) {}
    update(update: ViewUpdate) {
      if (!update.docChanged || update.state.field(changesField).base === null) return;
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        const { base } = this.view.state.field(changesField);
        this.view.dispatch({ effects: setDiff.of(compute(base, this.view.state)) });
      }, SYNC_DELAY);
    }
    destroy() {
      window.clearTimeout(this.timer);
    }
  },
);

/** The change a line's bar belongs to, when it replaced or removed lines (and so can open). */
function openable(changes: Changes, line: number, count: number) {
  return changes.hunks.find((h) => h.old.to > h.old.from && hunkMarks(h, line, count)) ?? null;
}

class BarMarker extends GutterMarker {
  constructor(
    readonly mark: Mark | "old" | null,
    readonly hunk: number | null,
    readonly open: boolean,
  ) {
    super();
  }
  eq(other: BarMarker) {
    return other.mark === this.mark && other.hunk === this.hunk && other.open === this.open;
  }
  toDOM() {
    const cell = document.createElement("div");
    cell.className = "cm-bar";
    if (this.mark) cell.dataset.mark = this.mark;
    if (this.hunk !== null) {
      cell.dataset.hunk = String(this.hunk);
      cell.dataset.toggles = "";
      attachTip(cell, () => (this.open ? "Hide the previous version" : "Show the previous version"));
    }
    cell.append(document.createElement("i"));
    return cell;
  }
}

const EMPTY = new BarMarker(null, null, false);

/** HEAD's lines a change replaced, above the lines that replaced them. */
class OldLines extends WidgetType {
  constructor(
    readonly lines: { text: string; spans: LineSpans | undefined }[],
    readonly hunks: number[],
  ) {
    super();
  }
  eq(other: OldLines) {
    return other.hunks.join() === this.hunks.join() && other.lines.length === this.lines.length && other.lines.every((l, i) => l.text === this.lines[i].text && l.spans === this.lines[i].spans);
  }
  toDOM() {
    const box = document.createElement("div");
    box.className = "cm-old-lines";
    for (const { text, spans } of this.lines) {
      const row = document.createElement("div");
      row.className = "cm-old-line";
      let at = 0;
      for (const [from, to, cls] of spans ?? []) {
        if (from > at) row.append(text.slice(at, from));
        const span = document.createElement("span");
        span.className = cls;
        span.textContent = text.slice(from, to);
        row.append(span);
        at = to;
      }
      row.append(text.slice(at) || (at === 0 ? "\u200b" : ""));
      box.append(row);
    }
    return box;
  }
  get estimatedHeight() {
    return this.lines.length * 19;
  }
  ignoreEvent() {
    return false;
  }
}

// HEAD's colours, worked out once per text and grammar.
let baseColours: { base: string; language: unknown; lines: LineSpans[] } | null = null;

function oldLineWidgets(state: EditorState): DecorationSet {
  const changes = state.field(changesField);
  if (changes.base === null || changes.open.size === 0) return Decoration.none;
  const head = splitLines(changes.base);
  const language = state.facet(languageFacet);
  if (language && (baseColours?.base !== changes.base || baseColours.language !== language)) {
    baseColours = { base: changes.base, language, lines: highlightLines(changes.base, language) };
  }
  const colours = language ? baseColours!.lines : [];
  // Counted as the bars count lines: none after a final newline.
  const count = Math.max(1, Math.min(changes.marks.length, state.doc.lines));
  const at = new Map<number, { lines: OldLines["lines"]; hunks: number[] }>();
  for (const h of changes.hunks) {
    if (!changes.open.has(h.new.from) || h.old.to <= h.old.from) continue;
    // Lines removed from the end show above the last line.
    const anchor = Math.min(h.new.from, count - 1);
    const entry = at.get(anchor) ?? { lines: [], hunks: [] };
    for (let n = h.old.from; n < h.old.to; n++) entry.lines.push({ text: head[n] ?? "", spans: colours[n] });
    entry.hunks.push(h.new.from);
    at.set(anchor, entry);
  }
  const widgets = [...at].sort((a, b) => a[0] - b[0]).map(([line, entry]) =>
    Decoration.widget({ widget: new OldLines(entry.lines, entry.hunks), block: true, side: -1 }).range(state.doc.line(Math.min(line + 1, state.doc.lines)).from),
  );
  return Decoration.set(widgets);
}

const oldLines = EditorView.decorations.compute([changesField, languageFacet], oldLineWidgets);

class OldGutter extends GutterMarker {
  elementClass = "cm-old-gutter";
}
const OLD_GUTTER = new OldGutter();

export function changeBars(): Extension {
  return [
    changesField,
    follow,
    oldLines,
    // The gutters beside old lines are tinted with them.
    gutterWidgetClass.of((_, widget) => (widget instanceof OldLines ? OLD_GUTTER : null)),
    gutter({
      class: "cm-bar-gutter",
      lineMarker(view, block) {
        const changes = view.state.field(changesField);
        const line = view.state.doc.lineAt(block.from).number - 1;
        const mark = changes.marks[line] ?? null;
        if (!mark) return EMPTY;
        const hunk = openable(changes, line, changes.marks.length);
        return new BarMarker(mark, hunk?.new.from ?? null, !!hunk && changes.open.has(hunk.new.from));
      },
      widgetMarker(_, widget) {
        if (!(widget instanceof OldLines)) return null;
        return new BarMarker("old", widget.hunks[0], true);
      },
      lineMarkerChange: (update) => update.startState.field(changesField) !== update.state.field(changesField),
      initialSpacer: () => EMPTY,
      domEventHandlers: {
        mousedown(view, _block, event) {
          const target = (event.target as HTMLElement).closest<HTMLElement>("[data-toggles]");
          if (!target || (event as MouseEvent).button !== 0) return false;
          event.preventDefault();
          view.dispatch({ effects: toggleHunk.of(Number(target.dataset.hunk)) });
          return true;
        },
      },
    }),
  ];
}
