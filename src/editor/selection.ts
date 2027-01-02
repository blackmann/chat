import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, layer, RectangleMarker, type LayerMarker } from "@codemirror/view";
import { outline, type Box } from "./outline";

/*
 * The selection, drawn as one rounded shape that follows the ends of its
 * lines. CodeMirror's own is a square box per stretch, run out to the right
 * edge; editor.css hides that one.
 */

const RADIUS = 4;
const SVG = "http://www.w3.org/2000/svg";

class Shape implements LayerMarker {
  constructor(
    readonly box: Box,
    readonly path: string,
  ) {}
  eq(other: Shape) {
    const { box } = this;
    return other.path === this.path && other.box.left === box.left && other.box.top === box.top;
  }
  draw() {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("class", "cm-rounded-selection");
    svg.appendChild(document.createElementNS(SVG, "path"));
    this.place(svg);
    // Layers only ever place what they're given, whatever its namespace.
    return svg as unknown as HTMLElement;
  }
  update(dom: HTMLElement) {
    this.place(dom);
    return true;
  }
  private place(dom: Element) {
    const { left, top, right, bottom } = this.box;
    dom.setAttribute("width", String(right - left));
    dom.setAttribute("height", String(bottom - top));
    dom.setAttribute("style", `left:${left}px;top:${top}px`);
    dom.firstElementChild!.setAttribute("d", this.path);
  }
}

/** The boxes `from`–`to` covers, top to bottom; a line whose break is taken runs a little past its end. */
function boxesFor(view: EditorView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  const end = Math.min(to, view.viewport.to);
  for (let pos = Math.max(from, view.viewport.from); pos <= end; ) {
    const line = view.state.doc.lineAt(pos);
    const stop = Math.min(to, line.to);
    const pieces = pos < stop || to > line.to ? RectangleMarker.forRange(view, "", EditorSelection.range(pos, stop)) : [];
    pieces.forEach((piece, i) => {
      const past = to > line.to && i === pieces.length - 1 ? view.defaultCharacterWidth : 0;
      boxes.push({ left: piece.left, top: piece.top, right: piece.left + (piece.width ?? 0) + past, bottom: piece.top + piece.height });
    });
    pos = line.to + 1;
  }
  return boxes;
}

/** `above` draws over the text, for lines whose own background would cover it. */
export function roundedSelection({ above = false } = {}): Extension {
  return layer({
    above,
    class: "cm-rounded-selection-layer",
    update: (update) => update.docChanged || update.selectionSet || update.viewportChanged,
    markers: (view) =>
      view.state.selection.ranges.flatMap((range) =>
        range.empty ? [] : outline(boxesFor(view, range.from, range.to), view.defaultLineHeight, RADIUS).map(({ box, path }) => new Shape(box, path)),
      ),
  });
}
