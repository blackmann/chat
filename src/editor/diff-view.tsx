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
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EmptyState, Pill, Stat } from "../ui";
import { BlameCardBody, FloatingCard } from "./cards";
import { diffRows, diffSpan, diffText, type Bar, type DiffModel, type DiffRow } from "./diff";
import "./editor.css";
import { FindBar, hiddenPanel } from "./find-bar";
import { highlightLines, useLanguage, type LineSpans } from "./highlight";
import { blame, setBlame, setSymbol, symbolField, symbolHighlights } from "./marks";
import { PaneHeader } from "./pane-header";
import { pickedField, pickGutter, rangeOf, setPicked } from "./pick";
import { wordAt } from "./text";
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
  /** Who last changed a line of either side (1-based), shown after the cursor's row. */
  blame?: (side: "old" | "new", line: number) => BlameEntry | null;
  showBlame?: boolean;
  onOpenCommit?: (sha: string) => void;
  writeClipboard?: (text: string) => void;
  className?: string;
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

function DiffBody({ model, old, now, language, onPickLines, onAddPicked, blame: blameOf, showBlame, onOpenCommit, writeClipboard }: BodyProps) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const shown = useMemo(() => shownOf(model), [model]);
  // Each side coloured once, when the grammar's in; the rows draw plain until then.
  const colours = useMemo(() => (language ? { before: highlightLines(old ?? "", language), after: highlightLines(now, language) } : null), [language, old, now]);
  const latest = useRef({ onPickLines, onAddPicked, blameOf });
  latest.current = { onPickLines, onAddPicked, blameOf };
  const blameCard = useCard<BlameEntry>(300);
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
          highlightActiveLine(),
          symbolHighlights,
          search({ top: true, createPanel: hiddenPanel }),
          blame(() => ({
            onEnter: (entry, at) => blameCard.want(entry.sha, at, () => entry),
            onLeave: () => blameCard.leave(),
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
                if (v.state.field(symbolField)) effects.push(setSymbol.of(null));
                else if (v.state.field(pickedField)) effects.push(setPicked.of(null));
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
              if (event.button !== 0 || event.shiftKey || event.altKey || event.detail > 1) return false;
              // A plain click picks the word under it, matched as text on both sides.
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY }, false);
              const line = v.state.doc.lineAt(pos);
              const box = v.coordsAtPos(pos, 1);
              const at = box && event.clientX < box.left && pos > line.from ? pos - 1 : pos;
              const word = wordAt(line.text, at - line.from);
              const effects: StateEffect<unknown>[] = [setSymbol.of(word ? { word: line.text.slice(word.from, word.to), id: Date.now(), server: null } : null)];
              if (v.state.field(pickedField)) effects.push(setPicked.of(null));
              v.dispatch({ effects });
              return false;
            },
          }),
        ],
      }),
    });
    setView(made);
    return () => {
      made.destroy();
      setView(null);
    };
  }, [shown, colours]);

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
