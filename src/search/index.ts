// Search across the project (⌘ ⇧ F) and Go to File (⌘ ⇧ O).
//
//   search_project → openProjectSearch(project, selectedText); openTab({ kind: "search" })
//   search tab body → <ProjectSearchView project roots isDirty onOpen onReplaced />
//     onOpen(path, line, first): open the file at `line`; with `first`, select
//     `matchRange(text, line, first)` in its editor
//   tab label → searchTabName(project)
//   find_in_files → show the Files page with <FindFile roots onOpen onClose focusKey /> atop it
import "./search.css";

export { ProjectSearchView, ROW as SEARCH_ROW, type ProjectSearchViewProps } from "./search-view";
export { FindFile, useFileIndex, SHOWN_FILES, type FindFileProps } from "./find-file";
export { openProjectSearch, runSearch, searchStore, searchTabName, searchIpc, patch as patchSearch, type SearchState, type Replaced, type FileItem } from "./state";
export { rankFiles, scoreFile, candidate, type FileCandidate } from "./files";
export {
  layout,
  insertSorted,
  matchLines,
  step,
  statusText,
  replacedText,
  byteToUtf16,
  matchRange,
  type Query,
  type FoundFile,
  type SearchLine,
  type Summary,
  type Row as SearchRow,
  type Picked,
} from "./model";
