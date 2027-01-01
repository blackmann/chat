// The Go to File box (⌘ ⇧ O) pinned atop the Files page, as find.rs drew
// it: a search field, a spinner while the files are listed, a close button,
// and below it the files matching, the picked one lit.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Path } from "../ipc";
import { Button, FileIcon, Icon, Line, ScrollArea, Spinner } from "../ui";
import { candidate, rankFiles, type FileCandidate } from "./files";
import { searchIpc } from "./state";

/** Files listed for a query; past these, typing more narrows it. */
export const SHOWN_FILES = 100;

/** The project's files to pick from, listed (again, when stale) as the box opens. */
export function useFileIndex(roots: Path[], open: boolean): { files: FileCandidate[]; indexing: boolean } {
  const [files, setFiles] = useState<FileCandidate[]>([]);
  const [indexing, setIndexing] = useState(false);
  const key = roots.join("\n");
  useEffect(() => {
    if (!open || roots.length === 0) return;
    let live = true;
    setIndexing(true);
    searchIpc
      .files(roots)
      .then((list) => live && setFiles(list.map((f) => candidate(f.path, f.rel))))
      .catch(() => {})
      .finally(() => live && setIndexing(false));
    return () => {
      live = false;
    };
  }, [key, open]);
  return { files, indexing };
}

export interface FindFileProps {
  roots: Path[];
  onOpen: (path: Path) => void;
  /** Escape or the close button: give focus back to what had it. */
  onClose: () => void;
  /** Bumped to focus the box again and select what's in it. */
  focusKey?: number;
}

/** What the box held when it last closed: it opens with it again, selected. */
let kept = "";

/** The box and the files under it; fills the Files page while it's open. */
export function FindFile({ roots, onOpen, onClose: close, focusKey = 0 }: FindFileProps) {
  const [query, setQueryState] = useState(kept);
  const setQuery = (q: string) => {
    kept = q;
    setQueryState(q);
  };
  // What had focus before the box took it, to give it back on closing.
  const before = useRef<HTMLElement | null>(null);
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { files, indexing } = useFileIndex(roots, true);
  const found = useMemo(() => rankFiles(files, query, SHOWN_FILES), [files, query]);
  const pick = Math.min(selected, Math.max(0, found.length - 1));

  useLayoutEffect(() => {
    const now = document.activeElement;
    if (now instanceof HTMLElement && now !== document.body && !now.closest(".find-file")) before.current = now;
    input.current?.focus();
    input.current?.select();
    setSelected(0);
  }, [focusKey]);

  const onClose = () => {
    const back = before.current;
    before.current = null;
    close();
    if (back?.isConnected) back.focus();
  };

  useLayoutEffect(() => {
    list.current?.querySelector(`[data-row="${pick}"]`)?.scrollIntoView({ block: "nearest" });
  }, [pick]);

  const open = (i: number) => {
    const file = found[i];
    if (!file) return;
    setSelected(i);
    onOpen(file.path);
  };

  return (
    <div className="find-file">
      <div className="find-file-box">
        <Icon name="search" size={14} className="find-file-icon" />
        <input
          ref={input}
          className="find-file-input"
          type="text"
          spellCheck={false}
          autoComplete="off"
          placeholder="Go to file…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
            list.current?.scrollTo({ top: 0 });
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (found.length) setSelected(Math.max(0, Math.min(found.length - 1, pick + (e.key === "ArrowDown" ? 1 : -1))));
            } else if (e.key === "Enter") {
              e.preventDefault();
              open(pick);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        {indexing && <Spinner />}
        <Button variant="ghost" size="sm" icon="x" tooltip="Close · esc" onClick={onClose} />
      </div>
      {found.length === 0 ? (
        <div className="find-file-empty">{indexing ? "Looking through the files…" : "No file matches."}</div>
      ) : (
        <ScrollArea ref={list} className="find-file-list">
          {found.map((file, i) => (
            <div key={file.path} data-row={i} className="find-file-row" data-selected={i === pick || undefined} onClick={() => open(i)}>
              <FileIcon path={file.path} />
              <Line text={file.label} detail={file.detail || undefined} detailColor="var(--quiet)" />
            </div>
          ))}
        </ScrollArea>
      )}
    </div>
  );
}
