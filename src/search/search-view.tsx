// The Search tab (⌘ ⇧ F), as project_search.rs drew it: the query with its
// case, word and regex toggles; replace and filter rows; a line saying how
// many matched; and the matches grouped by file, each with a line of
// context, drawn 22px a row and only those in view.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { useStore, type Path, type ProjectId } from "../ipc";
import { useLanguage, highlightLines } from "../editor";
import { Button, EmptyState, FileIcon, Icon, IconToggle, Pill, Spinner, isMac, toast, type IconName } from "../ui";
import { layout, placeOf, replacedText, sameQuery, segments, statusText, step, type FoundFile, type Row } from "./model";
import { patch, queryOf, runSearch, searchIpc, searchStore, type SearchState } from "./state";

/** How long typing rests before the search runs. */
const DEBOUNCE = 160;
/** Every row of the results is this tall: files, lines and the breaks between excerpts. */
export const ROW = 22;
/** Excerpts longer than this show without syntax colours. */
const MAX_COLOURED = 4000;

export interface ProjectSearchViewProps {
  project: ProjectId;
  /** The project's folders, in order. */
  roots: Path[];
  /** Whether a file has unsaved edits: Replace All leaves those alone. */
  isDirty: (path: Path) => boolean;
  /**
   * Open a result: `line` is 0-based; `first` is a match row's first match,
   * as bytes of the file's line (`matchRange` turns it into offsets), or
   * null for a line of context.
   */
  onOpen: (path: Path, line: number, first: [number, number] | null) => void;
  /** Replace All wrote these files (editors showing them reload from disk). */
  onReplaced?: (written: Path[]) => void;
}

const timers = new Map<ProjectId, number>();
function searchSoon(project: ProjectId, roots: Path[]) {
  window.clearTimeout(timers.get(project));
  timers.set(project, window.setTimeout(() => void runSearch(project, roots), DEBOUNCE));
}

type Option = "case" | "word" | "regex" | "replace" | "filters";

/** ⌥ ⌘ C, W, X, R and F. */
function optionFor(e: KeyboardEvent): Option | null {
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || !e.altKey || e.shiftKey) return null;
  return ({ KeyC: "case", KeyW: "word", KeyX: "regex", KeyR: "replace", KeyF: "filters" } as const)[e.code as "KeyC"] ?? null;
}

const secondaryEnter = (e: KeyboardEvent) => e.key === "Enter" && (isMac ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey;

export function ProjectSearchView({ project, roots, isDirty, onOpen, onReplaced }: ProjectSearchViewProps) {
  const store = searchStore(project);
  const s = useStore(store);
  const queryInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const includeInput = useRef<HTMLInputElement>(null);
  const rootsKey = roots.join("\n");
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  // Asked to show (⌘ ⇧ F): the query focused and selected, and searched.
  useLayoutEffect(() => {
    queryInput.current?.focus();
    queryInput.current?.select();
    if (s.focus > 0) searchSoon(project, rootsRef.current);
  }, [s.focus, project]);

  // The project's folders changed: its results are for the old ones.
  useEffect(() => {
    const now = searchStore(project).get();
    if (now.searched && now.roots.join("\n") !== rootsKey) void runSearch(project, rootsRef.current, true);
  }, [rootsKey, project]);

  const type = (field: "query" | "include" | "exclude" | "replace", value: string) => {
    patch(project, { [field]: value });
    if (field !== "replace") searchSoon(project, roots);
  };

  const toggle = (option: Option) => {
    const now = store.get();
    switch (option) {
      case "case":
        patch(project, { case_sensitive: !now.case_sensitive });
        break;
      case "word":
        patch(project, { whole_word: !now.whole_word });
        break;
      case "regex":
        patch(project, { regex: !now.regex });
        break;
      case "replace":
        patch(project, { showReplace: !now.showReplace });
        requestAnimationFrame(() => (now.showReplace ? queryInput : replaceInput).current?.focus());
        break;
      case "filters":
        patch(project, { showFilters: !now.showFilters });
        requestAnimationFrame(() => (now.showFilters ? queryInput : includeInput).current?.focus());
        break;
    }
    if (option === "case" || option === "word" || option === "regex") void runSearch(project, roots);
  };

  const stepPick = (forward: boolean) => {
    const now = store.get();
    const picked = step(now.results, now.picked, forward);
    if (!picked) return;
    // A match in a folded file unfolds it.
    const collapsed = new Set(now.collapsed);
    collapsed.delete(picked.path);
    patch(project, { picked, collapsed });
  };

  const open = (file: FoundFile, l: number) => {
    const line = file.lines[l];
    if (line.first) patch(project, { picked: { path: file.path, number: line.number } });
    onOpen(file.path, line.number, line.first);
  };

  /** ↵ in the query: open the picked match, or search when what's typed hasn't been yet. */
  const confirm = () => {
    const now = store.get();
    if (!sameQuery(now.searched, queryOf(now))) return void runSearch(project, roots);
    const at = placeOf(now.results, now.picked);
    if (at) open(now.results[at[0]], at[1]);
  };

  const replaceAll = async () => {
    const now = store.get();
    const query = queryOf(now);
    if (!sameQuery(now.searched, query) || now.results.length === 0) return void runSearch(project, roots);
    const paths = now.results.map((f) => f.path);
    try {
      const done = await searchIpc.replace(roots, query, now.replace, paths, paths.filter(isDirty));
      const { title, detail } = replacedText(done.replaced, done.files, done.skipped, done.failed);
      toast({ title, detail: detail ?? undefined, tone: done.failed ? "failed" : "done" });
      onReplaced?.(done.written);
    } catch (e) {
      toast({ title: "Couldn't replace", detail: String(e), tone: "failed" });
    }
    void runSearch(project, roots, true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const option = optionFor(e);
    if (option) {
      e.preventDefault();
      toggle(option);
    } else if (secondaryEnter(e)) {
      e.preventDefault();
      void replaceAll();
    }
  };

  const foldedAll = s.results.length > 0 && s.results.every((f) => s.collapsed.has(f.path));
  const status = s.error ? (
    <div className="psearch-error">{s.error}</div>
  ) : s.searched?.text ? (
    <div className="psearch-status">
      {!s.summary && <Spinner />}
      <span className="psearch-status-text">{statusText(s.total, s.results.length, !!s.summary?.limited)}</span>
      {s.results.length > 0 && (
        <Button
          variant="ghost"
          size="xs"
          icon={foldedAll ? "chevrons-up-down" : "chevrons-down-up"}
          onClick={() => patch(project, { collapsed: foldedAll ? new Set() : new Set(s.results.map((f) => f.path)) })}
        >
          {foldedAll ? "Expand all" : "Collapse all"}
        </Button>
      )}
    </div>
  ) : null;

  let body: ReactNode;
  if (s.results.length) {
    body = <Results project={project} state={s} onOpen={open} />;
  } else if (s.searched?.text && s.summary && !s.error) {
    body = <EmptyState icon="search" title="No results" detail="Nothing in the project's files matches." />;
  } else if (s.searched?.text) {
    body = null;
  } else {
    body = <EmptyState icon="search" title="Search the project" detail="Every folder in the project, leaving out what Git ignores." />;
  }

  return (
    <div className="psearch" onKeyDown={onKeyDown}>
      <div className="psearch-header">
        <div className="psearch-row">
          <Field
            icon="search"
            inputRef={queryInput}
            value={s.query}
            placeholder="Search all files…"
            onChange={(v) => type("query", v)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                stepPick(e.key === "ArrowDown");
              } else if (e.key === "Enter" && !secondaryEnter(e)) {
                e.preventDefault();
                confirm();
              }
            }}
          >
            <div className="psearch-toggles">
              <IconToggle icon="case-sensitive" on={s.case_sensitive} tooltip="Match case" keys="alt-secondary-c" onClick={() => toggle("case")} />
              <IconToggle icon="whole-word" on={s.whole_word} tooltip="Match whole words" keys="alt-secondary-w" onClick={() => toggle("word")} />
              <IconToggle icon="regex" on={s.regex} tooltip="Use regular expression" keys="alt-secondary-x" onClick={() => toggle("regex")} />
            </div>
          </Field>
          <IconToggle icon="replace" on={s.showReplace} tooltip="Replace" keys="alt-secondary-r" onClick={() => toggle("replace")} />
          <IconToggle icon="filter" on={s.showFilters} tooltip="Include and exclude files" keys="alt-secondary-f" onClick={() => toggle("filters")} />
        </div>
        {s.showReplace && (
          <div className="psearch-row">
            <Field
              icon="replace"
              inputRef={replaceInput}
              value={s.replace}
              placeholder="Replace with…"
              onChange={(v) => type("replace", v)}
              // Enter in the replace field replaces every match, as ⌘ ↵ does anywhere.
              onKeyDown={(e) => {
                if (e.key !== "Enter" || secondaryEnter(e) || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void replaceAll();
              }}
            />
            <Button variant="outline" size="sm" disabled={s.results.length === 0} tooltip="Replace every match" keys="secondary-enter" onClick={() => void replaceAll()}>
              Replace all
            </Button>
            {/* Keeps the field lined up with the query's, which has two toggles after it. */}
            <div style={{ width: 0 }} />
          </div>
        )}
        {s.showFilters && (
          <div className="psearch-row">
            <Field
              icon="filter"
              inputRef={includeInput}
              value={s.include}
              placeholder="Include, e.g. src/**/*.rs, *.toml"
              onChange={(v) => type("include", v)}
              onKeyDown={(e) => e.key === "Enter" && !secondaryEnter(e) && void runSearch(project, roots, true)}
            />
            <Field
              icon="x"
              value={s.exclude}
              placeholder="Exclude, e.g. tests/**, *.lock"
              onChange={(v) => type("exclude", v)}
              onKeyDown={(e) => e.key === "Enter" && !secondaryEnter(e) && void runSearch(project, roots, true)}
            />
          </div>
        )}
        {status}
      </div>
      <div className="psearch-body">{body}</div>
    </div>
  );
}

function Field({
  icon,
  value,
  placeholder,
  onChange,
  onKeyDown,
  inputRef,
  children,
}: {
  icon: IconName;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
}) {
  return (
    <div className="psearch-field">
      <Icon name={icon} size={14} className="psearch-field-icon" />
      <input ref={inputRef} type="text" spellCheck={false} autoComplete="off" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />
      {children}
    </div>
  );
}

function Results({ project, state, onOpen }: { project: ProjectId; state: SearchState; onOpen: (file: FoundFile, line: number) => void }) {
  const rows = useMemo(() => layout(state.results, state.collapsed), [state.results, state.collapsed]);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const several = state.roots.length > 1;
  const picked = placeOf(state.results, state.picked);

  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // A new search starts at the top.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [state.searched]);

  // The pick stepped to: centred when it's out of view.
  const pickedRow = picked ? rows.findIndex((r) => r.kind === "line" && r.file === picked[0] && r.line === picked[1]) : -1;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || pickedRow < 0) return;
    const y = pickedRow * ROW;
    if (y < el.scrollTop || y + ROW > el.scrollTop + el.clientHeight) el.scrollTop = y - el.clientHeight / 2 + ROW / 2;
  }, [pickedRow, state.picked]);

  const first = Math.max(0, Math.floor(view.top / ROW) - 8);
  const last = Math.min(rows.length, Math.ceil((view.top + view.height) / ROW) + 8);
  const toggleFold = (path: Path) => {
    const collapsed = new Set(state.collapsed);
    if (!collapsed.delete(path)) collapsed.add(path);
    patch(project, { collapsed });
  };

  return (
    <div ref={scroller} className="psearch-results" onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: rows.length * ROW, position: "relative" }}>
        {rows.slice(first, last).map((row, i) => {
          const n = first + i;
          return (
            <div key={n} className="psearch-slot" style={{ top: n * ROW }}>
              <ResultRow row={row} state={state} several={several} picked={!!picked && row.kind === "line" && row.file === picked[0] && row.line === picked[1]} onFold={toggleFold} onOpen={onOpen} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ResultRow({
  row,
  state,
  several,
  picked,
  onFold,
  onOpen,
}: {
  row: Row;
  state: SearchState;
  several: boolean;
  picked: boolean;
  onFold: (path: Path) => void;
  onOpen: (file: FoundFile, line: number) => void;
}) {
  if (row.kind === "gap") {
    return (
      <div className="psearch-line">
        <div className="psearch-gutter psearch-gap">⋯</div>
      </div>
    );
  }
  const file = state.results[row.file];
  if (row.kind === "header") {
    const root = state.roots[file.root] ?? "";
    let rel = root && file.path.startsWith(root) ? file.path.slice(root.length).replace(/^[\\/]/, "") : file.path;
    if (several) rel = `${root.split(/[\\/]/).filter(Boolean).pop()}/${rel}`;
    const at = rel.lastIndexOf("/");
    const [name, dir] = at < 0 ? [rel, ""] : [rel.slice(at + 1), rel.slice(0, at)];
    const open = !state.collapsed.has(file.path);
    return (
      <div className="psearch-file" onClick={() => onFold(file.path)}>
        <Icon name={open ? "chevron-down" : "chevron-right"} size={12} className="psearch-chevron" />
        <FileIcon path={file.path} size={13} />
        <span className="line psearch-file-name">
          <span className="line-text">{name}</span>
          {dir && (
            <span className="line-detail" style={{ color: "var(--quiet)" }}>
              {dir}
            </span>
          )}
        </span>
        <Pill color="var(--muted)" background="var(--panel)">
          {file.count}
        </Pill>
      </div>
    );
  }
  const line = file.lines[row.line];
  return (
    <div className="psearch-line" data-picked={picked || undefined} onClick={() => onOpen(file, row.line)}>
      <div className="psearch-gutter" data-match={!!line.first || undefined}>
        {line.number + 1}
      </div>
      <div className="psearch-code">
        <LineText file={file} index={row.line} />
      </div>
    </div>
  );
}

/** A file's excerpt lines coloured in its language, parsed once per file. */
const colours = new WeakMap<FoundFile, [number, number, string][][]>();

const LineText = memo(function LineText({ file, index }: { file: FoundFile; index: number }) {
  const language = useLanguage(file.path);
  const line = file.lines[index];
  let spans: [number, number, string][] = [];
  if (language && file.lines.length <= MAX_COLOURED) {
    let all = colours.get(file);
    if (!all) {
      all = highlightLines(file.lines.map((l) => l.text).join("\n"), language);
      colours.set(file, all);
    }
    spans = all[index] ?? [];
  }
  return (
    <>
      {segments(line.text.length, spans, line.matches).map((seg) => (
        <span key={seg.from} className={seg.cls ?? undefined} data-hit={seg.hit || undefined}>
          {line.text.slice(seg.from, seg.to)}
        </span>
      ))}
    </>
  );
});
