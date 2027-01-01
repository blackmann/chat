/*
 * What the editor components take and give. Lines in ranges are 1-based, as
 * shown; positions are the language server's (0-based line, UTF-16
 * character), plus the document offset for convenience.
 */

/** Lines `from` to `to`, inclusive, 1-based. */
export interface LineRange {
  from: number;
  to: number;
}

/** A place in the text as a language server counts it. */
export interface LspPosition {
  line: number;
  character: number;
}

export interface Position extends LspPosition {
  offset: number;
}

/** Who last changed a line. `time` is in Unix seconds. */
export interface BlameEntry {
  sha: string;
  author: string;
  time: number;
  summary: string;
  /** False for lines not committed yet ("You, not committed yet"). */
  committed: boolean;
}

/** Where a server says the picked symbol is used; `write` tints it as an assignment. */
export interface SymbolHighlight {
  from: LspPosition;
  to: LspPosition;
  write?: boolean;
}

/** A selection to comment on: its offsets and lines. */
export interface TextSelection {
  from: number;
  to: number;
  lines: LineRange;
  text: string;
}
