// Code: the file tab's editor, diffs, and highlighted code for everything else.
import "./editor.css";

export { CodeEditor, type CodeEditorHandle, type CodeEditorProps } from "./code-editor";
export { DiffView, type DiffViewProps, type DiffPick, type DiffViewHandle, type DiffState, type DiffAt, type DiffLsp } from "./diff-view";
export { ImageDiff, sizeLabel, type ImageSide } from "./image-diff";
export { PaneHeader } from "./pane-header";
export { pickedSymbol } from "./picked-symbol";
export { setPicked, pickedField, rangeOf } from "./pick";
export { CodeBlock, highlight, highlightLines, useLanguage, codeHighlighter } from "./highlight";
export { HoverCardBody, BlameCardBody, Prose } from "./cards";
export { languageFor, languageName, loadLanguage } from "./languages";
export { diffRows, diffText, diffSpan, lineHunks, lineMarks, type DiffModel, type DiffRow, type Hunk, type Mark } from "./diff";
export { hardTabs, hoverParts, wordAt, occurrences, ago } from "./text";
export type { BlameEntry, LineRange, LspPosition, Position, SymbolHighlight, TextSelection } from "./types";
