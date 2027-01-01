// Where text is in drawn Markdown, for find highlights, quote marks and
// comments on a selection.
//
// The scheme:
// - The root is `[data-md]`.
// - Each top-level block (paragraph, heading, list, table, code block,
//   diagram, quote…) is the element with `data-md-block="<i>"`: its index
//   among the text's blocks (0-based, space and link definitions not
//   counted), and `data-md-start`/`data-md-end`, its UTF-16 offsets in the
//   normalized source (`normalize(text)` from parse.ts: CRLF made LF, front
//   matter dropped, pasted markup fenced, spaced link paths bracketed).
// - A block's *text offsets* count the characters of its DOM text nodes in
//   document order, skipping anything inside `[data-md-skip]` (list markers,
//   checkboxes, chip icons, copy buttons). So a block's text is what a reader
//   sees of it, and an offset pair names a span in it stably across redraws.
// - Code blocks carry `data-md-lang`, and their `<pre>` `data-md-code`; chips
//   carry `data-md-chip="<reference>"`.

/** The block `node` is in, if it's in drawn Markdown. */
export function blockOf(node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  return element?.closest<HTMLElement>("[data-md-block]") ?? null;
}

function texts(block: Element): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n instanceof Element ? (n.hasAttribute("data-md-skip") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) out.push(n as Text);
  return out;
}

/** What a reader sees of a block, as its text offsets count it. */
export function blockText(block: Element): string {
  return texts(block)
    .map((t) => t.data)
    .join("");
}

/** A DOM position (as a selection gives) as a text offset in `block`; one in a skipped part counts as where that part is. */
export function textOffset(block: Element, node: Node, offset: number): number {
  const point = document.createRange();
  point.setStart(node, offset);
  let at = 0;
  for (const t of texts(block)) {
    if (t === node) return at + offset;
    // All of this text is before the point (or ends at it).
    if (point.comparePoint(t, t.data.length) <= 0) at += t.data.length;
    else break;
  }
  return at;
}

/** The DOM range for text offsets `start`–`end` in `block`, as `::highlight()` or a selection takes. */
export function textRange(block: Element, start: number, end: number): Range | null {
  const range = document.createRange();
  let at = 0;
  let started = false;
  for (const t of texts(block)) {
    const next = at + t.data.length;
    if (!started && start <= next) {
      range.setStart(t, start - at);
      started = true;
    }
    if (started && end <= next) {
      range.setEnd(t, end - at);
      return range;
    }
    at = next;
  }
  return null;
}
