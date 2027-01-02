import { openSearchPanel, search, searchKeymap, searchPanelOpen, getSearchQuery } from "@codemirror/search";
import { EditorState, RangeSet, StateField, type Range, type StateEffect } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  gutterLineClass,
  gutterWidgetClass,
  highlightActiveLine,
  keymap,
  lineNumbers,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import type { Language } from "@codemirror/language";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { EmptyState, Pill, Stat } from "../ui";
import { isMac } from "../ui/keys";
import { BlameCardBody, FloatingCard, HoverCardBody } from "./cards";
import { diffRows, diffSpan, diffText, type Bar, type DiffModel, type DiffRow } from "./diff";
import "./editor.css";
import { FindBar, hiddenPanel } from "./find-bar";
import { highlightLines, useLanguage, type LineSpans } from "./highlight";
import { blame, indentGuides, linkField, setBlame, setLink, setSymbol, symbolField, symbolHighlights } from "./marks";
import { PaneHeader } from "./pane-header";
import { pickedSymbol, unpick } from "./picked-symbol";
import { pickedField, pickGutter, rangeOf, setPicked } from "./pick";
import { roundedSelection } from "./selection";
import { DEFAULT_TAB_WIDTH, wordAt } from "./text";
import type { BlameEntry, LineRange } from "./types";
import { useCard } from "./use-card";

/*
 * A change drawn as Zed draws one (panes.rs's diff pane): the new file's
 * hunks with the removed lines among them, a coloured bar beside each run of
 * changes, the new side's line numbers, both sides' syntax colours, and a
 * quiet gap between hunks in place of `@@` lines. It's a read-only
 * CodeMirror underneath, so long diffs only draw what shows, and text can be
 * selected and found.
 */

/** Rows picked to add to the chat, with what a mention of them needs. */
export interface DiffPick {
  /** Which rows of the shown text, 1-based. */
  lines: LineRange;
  rows: DiffRow[];
  /** The line numbers they cover: the new side's, or the old's when they only remove. */
  span: { from: number; to: number } | null;
  /** The rows as a unified diff. */
  text: string;
}

/** What a diff's host asks of it (⌘ L from the menu, a comment going in). */
export interface DiffViewHandle {
  /** The rows picked in the gutter, else those the selection runs over; null when hidden or neither. */
  picked: () => DiffPick | null;
  /** Let the picked rows go. */
  clearPicked: () => void;
}

export type DiffState = { kind: "loading" } | { kind: "binary" } | { kind: "large" } | { kind: "error"; message: string };

export interface DiffViewProps {
  /** Picks the grammar; shown in the header when there is one. */
  path: string;
  /** The text before (null for a new file) and after. */
  old?: string | null;
  new?: string;
  /** Rows worked out elsewhere, in place of `old` and `new`. */
  model?: DiffModel;
  /** A diff that can't be drawn, or isn't in yet. */
  state?: DiffState;
  /** Draw the thread diff's header: the path, "New file", and the counts. */
  header?: boolean;
  onPickLines?: (pick: DiffPick | null) => void;
  onAddPicked?: (pick: DiffPick) => void;
  handle?: RefObject<DiffViewHandle | null>;
  /** Who last changed a line of either side (1-based), shown after the cursor's row. */
  blame?: (side: "old" | "new", line: number) => BlameEntry | null;
  showBlame?: boolean;
  onOpenCommit?: (sha: string) => void;
  writeClipboard?: (text: string) => void;
  tabWidth?: number;
  /** Indent guides; on by default. */
  guides?: boolean;
  /** The file's language server, asked about a row's word (src/lsp's `useDiffLsp`). */
  lsp?: DiffLsp;
  /** The app's Markdown renderer, for hover docs. */
  renderMarkdown?: (text: string) => ReactNode;
  className?: string;
}

/** A word in a row: which side's line (1-based) it's on, and where (UTF-16). */
export interface DiffAt {
  side: "old" | "new";
  line: number;
  character: number;
  word: string;
}

/** What a language server answers about a diff's words; highlights come back as new-side lines. */
export interface DiffLsp {
  highlights: (at: DiffAt) => Promise<{ line: number; from: number; to: number; write: boolean }[] | null>;
  definition: (at: DiffAt) => Promise<boolean>;
  onDefinition: (at: DiffAt) => void;
  onReferences: (at: DiffAt) => void;
  hover: (at: DiffAt) => Promise<string | null>;
}

// ── Extensions ──────────────────────────────────────────────────────────────

/** The quiet gap between two hunks. */
class Gap extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const gap = document.createElement("div");
    gap.className = "cm-diff-gap";
    return gap;
  }
  get estimatedHeight() {
    return 14;
  }
}

class GapGutter extends GutterMarker {
  elementClass = "cm-diff-gap-gutter";
}
const GAP_GUTTER = new GapGutter();

class BarMarker extends GutterMarker {
  constructor(readonly bar: Bar | null) {
    super();
  }
  eq(other: BarMarker) {
    return other.bar === this.bar;
  }
  toDOM() {
    const cell = document.createElement("div");
    cell.className = "cm-diff-bar";
    if (this.bar) cell.dataset.bar = this.bar;
    return cell;
  }
}
class RowGutter extends GutterMarker {
  constructor(readonly elementClass: string) {
    super();
  }
}
const ROW_GUTTER = { add: new RowGutter("cm-diff-add-gutter"), del: new RowGutter("cm-diff-del-gutter"), picked: new RowGutter("cm-picked-gutter") };

const BARS = { none: new BarMarker(null), added: new BarMarker("added"), removed: new BarMarker("removed"), replaced: new BarMarker("replaced") };

/** A diff as the editor shows it: its rows without the `@@` ones, and where each hunk starts. */
interface Shown {
  rows: DiffRow[];
  bars: (Bar | null)[];
  /** Lines (1-based) that open a hunk after the first. */
  gaps: number[];
  text: string;
}

function shownOf(model: DiffModel): Shown {
  const rows: DiffRow[] = [];
  const bars: (Bar | null)[] = [];
  const gaps: number[] = [];
  model.rows.forEach((row, i) => {
    if (row.kind === "hunk") {
      if (rows.length) gaps.push(rows.length + 1);
      return;
    }
    rows.push(row);
    bars.push(model.bars[i]);
  });
  return { rows, bars, gaps, text: rows.map((r) => r.text).join("\n") };
}

function diffExtensions(shown: Shown, colours: { before: LineSpans[]; after: LineSpans[] } | null) {
  const kinds = StateField.define<DecorationSet>({
    create(state) {
      const marks: Range<Decoration>[] = [];
      shown.rows.forEach((row, i) => {
        if (row.kind === "add" || row.kind === "del") marks.push(Decoration.line({ class: `cm-diff-${row.kind}` }).range(state.doc.line(i + 1).from));
      });
      for (const line of shown.gaps) marks.push(Decoration.widget({ widget: new Gap(), block: true, side: -1 }).range(state.doc.line(line).from));
      return Decoration.set(marks, true);
    },
    update: (value) => value,
    provide: (field) => EditorView.decorations.from(field),
  });
  // Added and removed rows are tinted from edge to edge, gutters too.
  const gutterTints = StateField.define<RangeSet<GutterMarker>>({
    create(state) {
      const marks: Range<GutterMarker>[] = [];
      shown.rows.forEach((row, i) => {
        if (row.kind === "add" || row.kind === "del") marks.push(ROW_GUTTER[row.kind].range(state.doc.line(i + 1).from));
      });
      return RangeSet.of(marks);
    },
    update: (value) => value,
    provide: (field) => gutterLineClass.from(field),
  });
  const pickedTint = gutterLineClass.compute([pickedField], (state) => {
    const picked = state.field(pickedField);
    if (!picked) return RangeSet.empty;
    const { from, to } = rangeOf(picked);
    const marks: Range<GutterMarker>[] = [];
    for (let n = from; n <= Math.min(to, state.doc.lines); n++) marks.push(ROW_GUTTER.picked.range(state.doc.line(n).from));
    return RangeSet.of(marks);
  });
  const syntax = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = this.build(view);
      }
      update(update: ViewUpdate) {
        if (update.viewportChanged) this.decorations = this.build(update.view);
      }
      build(view: EditorView) {
        if (!colours) return Decoration.none;
        const marks: Range<Decoration>[] = [];
        for (const { from, to } of view.visibleRanges) {
          for (let pos = from; pos <= to; ) {
            const line = view.state.doc.lineAt(pos);
            pos = line.to + 1;
            const row = shown.rows[line.number - 1];
            const spans = row.kind === "del" ? colours.before[row.old! - 1] : colours.after[row.new! - 1];
            for (const [a, b, cls] of spans ?? []) {
              // A row that doesn't match its source can't take that source's ranges.
              if (b <= line.length) marks.push(Decoration.mark({ class: cls }).range(line.from + a, line.from + b));
            }
          }
        }
        return Decoration.set(marks, true);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
  return [
    kinds,
    gutterTints,
    pickedTint,
    syntax,
    gutterWidgetClass.of((_, widget) => (widget instanceof Gap ? GAP_GUTTER : null)),
    gutter({
      class: "cm-diff-bars",
      lineMarker: (view, block) => BARS[shown.bars[view.state.doc.lineAt(block.from).number - 1] ?? "none"],
      initialSpacer: () => BARS.none,
    }),
    // Removed lines have no place in the new file, so no number.
    lineNumbers({ formatNumber: (n) => String(shown.rows[n - 1]?.new ?? "") }),
  ];
}

// ── The view ────────────────────────────────────────────────────────────────

const EMPTY: Record<Exclude<DiffState["kind"], "loading">, [string, string]> = {
  binary: ["Binary file", "Its change can't be shown as text."],
  large: ["Large file", "This file is too large to diff here."],
  error: ["No diff", ""],
};

export function DiffView(props: DiffViewProps) {
  const { path, old = null, new: now = "", model: given, state, header = false, className = "" } = props;
  const model = useMemo(() => (state ? null : (given ?? diffRows(old ?? "", now))), [given, old, now, state]);
  const language = useLanguage(path);
  const title = header ? (
    <PaneHeader icon="file-diff" path={path}>
      {old === null && !given && !state && <Pill color="var(--green)" background="var(--green-tint)" className="pill-ui">New file</Pill>}
      {model && <Stat adds={model.adds} dels={model.dels} />}
    </PaneHeader>
  ) : null;

  let body;
  if (state?.kind === "loading") body = <div className="diff-loading">Loading diff…</div>;
  else if (state) {
    const [heading, detail] = EMPTY[state.kind];
    body = <EmptyState icon="file-diff" title={heading} detail={state.kind === "error" ? state.message : detail} />;
  } else if (!model) body = <EmptyState icon="file-diff" title={EMPTY.large[0]} detail={EMPTY.large[1]} />;
  else if (!model.rows.length) body = <EmptyState icon="file-diff" title="No changes" detail="The two sides are the same." />;
  else body = <DiffBody {...props} model={model} old={old} now={now} language={language} />;

  return (
    <div className={`diff-view ${className}`}>
      {title}
      {body}
    </div>
  );
}

interface BodyProps extends DiffViewProps {
  model: DiffModel;
  old: string | null;
  now: string;
  language: Language | null;
}

/** ⌘ alone (with or without ⇧), as the file editor takes it. */
const isLinkMod = (e: MouseEvent) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey;

function DiffBody({ model, old, now, language, onPickLines, onAddPicked, handle, blame: blameOf, showBlame, onOpenCommit, writeClipboard, tabWidth = DEFAULT_TAB_WIDTH, guides = true, lsp, renderMarkdown, path }: BodyProps) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const shown = useMemo(() => shownOf(model), [model]);
  // Each side coloured once, when the grammar's in; the rows draw plain until then.
  const colours = useMemo(() => (language ? { before: highlightLines(old ?? "", language), after: highlightLines(now, language) } : null), [language, old, now]);
  const latest = useRef({ onPickLines, onAddPicked, blameOf, lsp });
  latest.current = { onPickLines, onAddPicked, blameOf, lsp };
  const blameCard = useCard<BlameEntry>(300);
  const hoverCard = useCard<{ markdown: string }>(450);
  const cards = useRef({ hoverCard, blameCard });
  cards.current = { hoverCard, blameCard };
  const [findOpen, setFindOpen] = useState(false);
  const [findVersion, setFindVersion] = useState(0);
  const [findFocus, setFindFocus] = useState(0);
  // No cursor row, nor its blame, until a click puts one there.
  const [touched, setTouched] = useState(false);

  const pickOf = (lines: LineRange): DiffPick => {
    const rows = shown.rows.slice(lines.from - 1, lines.to);
    return { lines, rows, span: diffSpan(rows), text: diffText(rows) };
  };

  useLayoutEffect(() => {
    /** The word under a point and where it is in its side's file. */
    const wordAtPoint = (v: EditorView, x: number, y: number) => {
      const pos = v.posAtCoords({ x, y }, false);
      const line = v.state.doc.lineAt(pos);
      const box = v.coordsAtPos(pos, 1);
      const at = box && x < box.left && pos > line.from ? pos - 1 : pos;
      const word = wordAt(line.text, at - line.from);
      if (!word) return null;
      const row = shown.rows[line.number - 1];
      const side = row?.kind === "del" ? "old" : "new";
      const n = side === "old" ? row?.old : row?.new;
      const text = line.text.slice(word.from, word.to);
      return { from: line.from + word.from, to: line.from + word.to, text, at: n ? { side, line: n, character: word.from, word: text } as DiffAt : null };
    };
    /** Rows showing new-side line n, for the server's highlights. */
    const rowsOf = new Map<number, number[]>();
    shown.rows.forEach((row, i) => {
      if (row.kind !== "del" && row.new) rowsOf.set(row.new, [...(rowsOf.get(row.new) ?? []), i + 1]);
    });
    let linkAsked: string | null = null;
    const checkLink = (v: EditorView, x: number, y: number, held: boolean) => {
      const server = latest.current.lsp;
      const word = held && server ? wordAtPoint(v, x, y) : null;
      const current = v.state.field(linkField);
      if (!word?.at || !server) {
        linkAsked = null;
        if (current) v.dispatch({ effects: setLink.of(null) });
        v.dom.classList.remove("cm-linking");
        return;
      }
      const key = `${word.from}:${word.to}`;
      if (linkAsked === key) return;
      linkAsked = key;
      if (current) v.dispatch({ effects: setLink.of(null) });
      v.dom.classList.remove("cm-linking");
      void server.definition(word.at).then((found) => {
        if (!found || linkAsked !== key) return;
        v.dispatch({ effects: setLink.of({ from: word.from, to: word.to }) });
        v.dom.classList.add("cm-linking");
      });
    };
    const made = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: shown.text,
        extensions: [
          pickGutter(() => ({
            onChange: (lines) => latest.current.onPickLines?.(lines && pickOf(lines)),
            onAdd: (lines) => latest.current.onAddPicked?.(pickOf(lines)),
          })),
          diffExtensions(shown, colours),
          EditorState.readOnly.of(true),
          EditorState.tabSize.of(tabWidth),
          guides ? indentGuides : [],
          highlightActiveLine(),
          // Over the text: added and removed rows have solid backgrounds.
          roundedSelection({ above: true }),
          symbolHighlights,
          search({ top: true, createPanel: hiddenPanel }),
          blame(() => ({
            onEnter: (entry, at) => cards.current.blameCard.want(entry.sha, at, () => entry),
            onLeave: () => cards.current.blameCard.leave(),
          })),
          keymap.of([
            {
              key: "Mod-f",
              run: (v) => {
                if (!searchPanelOpen(v.state)) openSearchPanel(v);
                setFindFocus((n) => n + 1);
                return true;
              },
              preventDefault: true,
            },
            {
              key: "Escape",
              run: (v) => {
                if (searchPanelOpen(v.state)) return false;
                const effects = [];
                if (v.state.field(symbolField)) {
                  effects.push(setSymbol.of(null));
                  unpick(v);
                } else if (v.state.field(pickedField)) effects.push(setPicked.of(null));
                if (effects.length) v.dispatch({ effects });
                return effects.length > 0;
              },
            },
            ...searchKeymap.filter((b) => b.key !== "Mod-f"),
            ...defaultKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            const open = searchPanelOpen(update.state);
            if (open !== searchPanelOpen(update.startState)) setFindOpen(open);
            if (open && (update.docChanged || update.selectionSet || getSearchQuery(update.state) !== getSearchQuery(update.startState))) setFindVersion((n) => n + 1);
          }),
          EditorView.domEventHandlers({
            mousedown(event, v) {
              setTouched(true);
              cards.current.hoverCard.hide();
              const server = latest.current.lsp;
              if (event.button === 0 && server && isLinkMod(event)) {
                // ⌘-click: to the definition; with ⇧, the references.
                event.preventDefault();
                const word = wordAtPoint(v, event.clientX, event.clientY);
                if (word?.at) (event.shiftKey ? server.onReferences : server.onDefinition)(word.at);
                return true;
              }
              if (event.button !== 0 || event.shiftKey || event.altKey || event.detail > 1) return false;
              // A plain click picks the word under it, matched as text on both sides until the server says where it's used.
              const word = wordAtPoint(v, event.clientX, event.clientY);
              const id = Date.now();
              const effects: StateEffect<unknown>[] = [setSymbol.of(word ? { word: word.text, id, server: null } : null)];
              if (v.state.field(pickedField)) effects.push(setPicked.of(null));
              v.dispatch({ effects });
              // F12 and ⇧F12 look this one up.
              const picked = word?.at;
              if (picked && server) pickedSymbol.current = { owner: v, look: (kind) => (kind === "references" ? server.onReferences : server.onDefinition)(picked) };
              else unpick(v);
              if (word?.at && server) {
                void server.highlights(word.at).then((found) => {
                  const mark = v.state.field(symbolField);
                  if (!found || !mark || mark.id !== id) return;
                  const ranges = found.flatMap((h) =>
                    (rowsOf.get(h.line) ?? []).map((n) => {
                      const line = v.state.doc.line(n);
                      return { from: Math.min(line.to, line.from + h.from), to: Math.min(line.to, line.from + h.to), write: h.write };
                    }),
                  );
                  v.dispatch({ effects: setSymbol.of({ ...mark, server: ranges }) });
                });
              }
              return false;
            },
            mousemove(event, v) {
              if (event.buttons) return false;
              const server = latest.current.lsp;
              if (!server) return false;
              checkLink(v, event.clientX, event.clientY, isLinkMod(event));
              const word = wordAtPoint(v, event.clientX, event.clientY);
              if (!word?.at) {
                cards.current.hoverCard.leave();
                return false;
              }
              const at = word.at;
              cards.current.hoverCard.want(`${word.from}:${word.to}`, { x: event.clientX, y: event.clientY }, async () => {
                const markdown = await server.hover(at);
                return markdown?.trim() ? { markdown } : null;
              });
              return false;
            },
            mouseleave(_, v) {
              cards.current.hoverCard.leave();
              checkLink(v, 0, 0, false);
              return false;
            },
            keyup(event, v) {
              if (event.key === "Meta" || event.key === "Control") checkLink(v, 0, 0, false);
              return false;
            },
          }),
        ],
      }),
    });
    setView(made);
    return () => {
      unpick(made);
      made.destroy();
      setView(null);
    };
  }, [shown, colours, tabWidth, guides]);

  useEffect(() => {
    if (!handle || !view) return;
    const mine: DiffViewHandle = {
      picked: () => {
        // A pane behind another tab has nothing to add.
        if (!view.dom.offsetParent) return null;
        const picked = view.state.field(pickedField);
        if (picked) return pickOf(rangeOf(picked));
        const { from, to, empty } = view.state.selection.main;
        if (empty) return null;
        const last = view.state.doc.lineAt(to);
        // A selection ending at a line's start doesn't take that line.
        const end = last.from === to && last.number > view.state.doc.lineAt(from).number ? last.number - 1 : last.number;
        return pickOf({ from: view.state.doc.lineAt(from).number, to: end });
      },
      clearPicked: () => view.state.field(pickedField) && view.dispatch({ effects: setPicked.of(null) }),
    };
    handle.current = mine;
    return () => {
      if (handle.current === mine) handle.current = null;
    };
  }, [view, handle, shown]);

  // A removed row was last written in the old side; the rest, in the new.
  useEffect(() => {
    const lookup = blameOf
      ? (line: number) => {
          const row = shown.rows[line - 1];
          if (!row) return null;
          return row.kind === "del" ? latest.current.blameOf!("old", row.old!) : row.new ? latest.current.blameOf!("new", row.new) : null;
        }
      : null;
    view?.dispatch({ effects: setBlame.of({ lookup, shown: !!showBlame && touched }) });
  }, [view, !!blameOf, showBlame, shown, touched]);

  return (
    <div className="diff-body">
      <div ref={host} className="code-editor-host cm-diff" data-touched={touched || undefined} />
      {view && findOpen && <FindBar view={view} version={findVersion} focusKey={findFocus} />}
      {hoverCard.card && (
        <FloatingCard at={hoverCard.card.at} offset={{ x: 0, y: 18 }} className="hover-card" onEnter={hoverCard.enterCard} onLeave={hoverCard.leaveCard}>
          <HoverCardBody markdown={hoverCard.card.value.markdown} lang={path} renderMarkdown={renderMarkdown} />
        </FloatingCard>
      )}
      {blameCard.card && (
        <FloatingCard at={blameCard.card.at} offset={{ x: -12, y: 14 }} className="blame-card" onEnter={blameCard.enterCard} onLeave={blameCard.leaveCard}>
          <BlameCardBody
            entry={blameCard.card.value}
            onCopy={(text) => (writeClipboard ? writeClipboard(text) : void navigator.clipboard?.writeText(text))}
            onOpenCommit={
              onOpenCommit &&
              ((sha) => {
                blameCard.hide();
                onOpenCommit(sha);
              })
            }
          />
        </FloatingCard>
      )}
    </div>
  );
}
