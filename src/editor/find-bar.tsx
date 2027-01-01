import { closeSearchPanel, findNext, findPrevious, getSearchQuery, SearchQuery, setSearchQuery } from "@codemirror/search";
import type { EditorView } from "@codemirror/view";
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Button, Icon } from "../ui";
import { isMac } from "../ui/keys";

/*
 * Find in a file, floating over the editor's top corner as the terminal's
 * find bar does. CodeMirror's search does the finding and marks the matches;
 * its own panel is kept out of sight.
 */

/** Counting stops here, to stay quick in huge files. */
const MAX_COUNTED = 9999;

/** "3 of 12", "12 found", "No matches", by where the selection is among the matches. */
export function findStatus(view: EditorView): string {
  const query = getSearchQuery(view.state);
  if (!query.search) return "";
  if (!query.valid) return "Not a valid pattern";
  const { from, to } = view.state.selection.main;
  let total = 0;
  let current = -1;
  const cursor = query.getCursor(view.state);
  for (let step = cursor.next(); !step.done; step = cursor.next()) {
    if (step.value.from === from && step.value.to === to) current = total;
    if (++total > MAX_COUNTED) break;
  }
  if (total === 0) return "No matches";
  const count = total > MAX_COUNTED ? `${MAX_COUNTED.toLocaleString()}+` : total.toLocaleString();
  return current >= 0 ? `${(current + 1).toLocaleString()} of ${count}` : `${count} found`;
}

/** A panel CodeMirror counts as open, so it marks matches, with nothing in it. */
export const hiddenPanel = () => {
  const dom = document.createElement("div");
  dom.className = "cm-find-hidden";
  return { dom, top: true };
};

interface Props {
  view: EditorView;
  /** Bumped as the text, selection or query change, to count again. */
  version: number;
  /** Bumped by ⌘ F while open, to take the keys again. */
  focusKey: number;
}

export function FindBar({ view, version, focusKey }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const query = getSearchQuery(view.state);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusKey]);

  const set = (search: string) => {
    const next = new SearchQuery({ ...query, search, literal: !query.regexp });
    view.dispatch({ effects: setSearchQuery.of(next) });
  };
  const toggle = (key: "caseSensitive" | "wholeWord" | "regexp") => {
    const next = new SearchQuery({ ...query, [key]: !query[key], literal: key === "regexp" ? query.regexp : !query.regexp });
    view.dispatch({ effects: setSearchQuery.of(next) });
  };
  const close = () => {
    closeSearchPanel(view);
    view.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const mod = isMac ? event.metaKey : event.ctrlKey;
    if (event.key === "Enter" || (mod && event.key.toLowerCase() === "g")) {
      event.preventDefault();
      (event.shiftKey ? findPrevious : findNext)(view);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  void version;
  const status = findStatus(view);
  return (
    <div className="editor-find" data-tauri-drag-region="false">
      <label className="editor-find-field">
        <Icon name="search" size={14} className="editor-find-icon" />
        <input ref={input} spellCheck={false} placeholder="Find in file" value={query.search} onChange={(e) => set(e.target.value)} onKeyDown={onKeyDown} />
      </label>
      <span className="editor-find-count">{status}</span>
      <Button variant="ghost" size="sm" icon="case-sensitive" tooltip="Match case" selected={query.caseSensitive} onMouseDown={(e) => e.preventDefault()} onClick={() => toggle("caseSensitive")} />
      <Button variant="ghost" size="sm" icon="whole-word" tooltip="Whole word" selected={query.wholeWord} onMouseDown={(e) => e.preventDefault()} onClick={() => toggle("wholeWord")} />
      <Button variant="ghost" size="sm" icon="regex" tooltip="Regular expression" selected={query.regexp} onMouseDown={(e) => e.preventDefault()} onClick={() => toggle("regexp")} />
      <Button variant="ghost" size="sm" icon="chevron-up" tooltip="Previous match" keys="shift-enter" onMouseDown={(e) => e.preventDefault()} onClick={() => findPrevious(view)} />
      <Button variant="ghost" size="sm" icon="chevron-down" tooltip="Next match" keys="enter" onMouseDown={(e) => e.preventDefault()} onClick={() => findNext(view)} />
      <Button variant="ghost" size="sm" icon="x" tooltip="Close" keys="escape" onClick={close} />
    </div>
  );
}
