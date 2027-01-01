import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, gutter, GutterMarker, type BlockInfo } from "@codemirror/view";
import { attachTip } from "./tip";
import type { LineRange } from "./types";

/*
 * The gutter left of the line numbers, for picking whole lines to add to the
 * chat: a `+` shows on the hovered line; a click picks a line, shift-click
 * extends, and a drag extends over the lines it passes. Picked lines draw as
 * one blue pill down the gutter with the `+` at its top, which adds them.
 */

export interface Picked {
  anchor: number;
  head: number;
}

export const rangeOf = (picked: Picked): LineRange => ({ from: Math.min(picked.anchor, picked.head), to: Math.max(picked.anchor, picked.head) });

export const setPicked = StateEffect.define<Picked | null>();
/** The line the pointer is over, anywhere on it, so its `+` shows. */
export const setHovered = StateEffect.define<number | null>();

export const pickedField = StateField.define<Picked | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPicked)) value = effect.value;
    if (value && tr.docChanged) {
      // Lines follow edits above them; a pick past the end is let go.
      const lines = tr.state.doc.lines;
      const map = (n: number) => tr.state.doc.lineAt(tr.changes.mapPos(tr.startState.doc.line(Math.min(n, tr.startState.doc.lines)).from)).number;
      value = value.anchor > lines && value.head > lines ? null : { anchor: map(value.anchor), head: map(value.head) };
    }
    return value;
  },
  provide: (field) =>
    EditorView.decorations.compute([field], (state) => {
      const picked = state.field(field);
      if (!picked) return Decoration.none;
      const { from, to } = rangeOf(picked);
      const line = Decoration.line({ class: "cm-picked" });
      const marks = [];
      for (let n = from; n <= Math.min(to, state.doc.lines); n++) marks.push(line.range(state.doc.line(n).from));
      return Decoration.set(marks);
    }),
});

const hoveredField = StateField.define<number | null>({
  create: () => null,
  update: (value, tr) => tr.effects.reduce((v, e) => (e.is(setHovered) ? e.value : v), value),
});

type Kind = "idle" | "hover" | "single" | "first" | "mid" | "last";

const PLUS = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>';

class PickMarker extends GutterMarker {
  constructor(readonly kind: Kind) {
    super();
  }
  eq(other: PickMarker) {
    return other.kind === this.kind;
  }
  toDOM() {
    const cell = document.createElement("div");
    cell.className = "cm-pick";
    cell.dataset.kind = this.kind;
    const mark = document.createElement("div");
    mark.className = "cm-pick-mark";
    if (this.kind !== "mid" && this.kind !== "last") mark.innerHTML = PLUS;
    cell.append(mark);
    if (this.kind === "single" || this.kind === "first") attachTip(mark, () => "Comment");
    return cell;
  }
}

const MARKERS = Object.fromEntries((["idle", "hover", "single", "first", "mid", "last"] as Kind[]).map((k) => [k, new PickMarker(k)])) as Record<Kind, PickMarker>;

export interface PickOptions {
  /** The picked lines changed; null when let go. */
  onChange?: (range: LineRange | null) => void;
  /** The `+` atop picked lines was pressed. */
  onAdd?: (range: LineRange) => void;
}

const lineOf = (view: EditorView, block: BlockInfo) => view.state.doc.lineAt(block.from).number;

/** The line at a point down the window, kept within the text. */
function lineAtY(view: EditorView, y: number) {
  const block = view.lineBlockAtHeight(y - view.documentTop);
  return view.state.doc.lineAt(Math.min(block.from, view.state.doc.length)).number;
}

export function pickGutter(options: () => PickOptions): Extension {
  return [
    pickedField,
    hoveredField,
    gutter({
      class: "cm-pick-gutter",
      lineMarker(view, block) {
        const n = lineOf(view, block);
        const picked = view.state.field(pickedField);
        if (picked) {
          const { from, to } = rangeOf(picked);
          if (n >= from && n <= to) return MARKERS[from === to ? "single" : n === from ? "first" : n === to ? "last" : "mid"];
        }
        return MARKERS[view.state.field(hoveredField) === n ? "hover" : "idle"];
      },
      lineMarkerChange: (update) =>
        update.startState.field(pickedField) !== update.state.field(pickedField) ||
        update.startState.field(hoveredField) !== update.state.field(hoveredField),
      initialSpacer: () => MARKERS.idle,
      domEventHandlers: {
        mousedown(view, block, event) {
          const e = event as MouseEvent;
          if (e.button !== 0) return false;
          e.preventDefault();
          const n = lineOf(view, block);
          const picked = view.state.field(pickedField);
          if (!e.shiftKey && picked && rangeOf(picked).from === n) {
            options().onAdd?.(rangeOf(picked));
            return true;
          }
          const anchor = e.shiftKey && picked ? picked.anchor : n;
          view.dispatch({ effects: setPicked.of({ anchor, head: n }) });
          // Away from wherever the keys were, so Escape lets the pick go.
          view.focus();
          const move = (m: MouseEvent) => {
            const head = lineAtY(view, m.clientY);
            const now = view.state.field(pickedField);
            if (now && now.head !== head) view.dispatch({ effects: setPicked.of({ anchor: now.anchor, head }) });
          };
          const up = () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
          };
          window.addEventListener("mousemove", move);
          window.addEventListener("mouseup", up);
          return true;
        },
      },
    }),
    EditorView.updateListener.of((update) => {
      const before = update.startState.field(pickedField);
      const after = update.state.field(pickedField);
      if (before === after) return;
      const same = before && after && rangeOf(before).from === rangeOf(after).from && rangeOf(before).to === rangeOf(after).to;
      if (!same) options().onChange?.(after ? rangeOf(after) : null);
    }),
    EditorView.domEventHandlers({
      mousemove(event, view) {
        const n = lineAtY(view, event.clientY);
        if (view.state.field(hoveredField) !== n) view.dispatch({ effects: setHovered.of(n) });
      },
      mouseleave(_, view) {
        if (view.state.field(hoveredField) !== null) view.dispatch({ effects: setHovered.of(null) });
      },
    }),
  ];
}
