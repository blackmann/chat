// A conflicted file's text as the lines around its conflicts and the
// conflicts themselves, as core::git::conflict_pieces reads it, and the rows
// the conflict view draws from them.

export interface ConflictBlock {
  current: string;
  incoming: string;
  currentName: string;
  incomingName: string;
  /** The block as it stands in the file, markers included. */
  raw: string;
}

export type ConflictPiece = { kind: "text"; text: string } | { kind: "block"; block: ConflictBlock };

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** Whether `line` is a marker, `mark` then a space, a line end or nothing. */
function marker(line: string, mark: string): string | null {
  if (!line.startsWith(mark)) return null;
  const rest = line.slice(mark.length);
  return rest === "" || /^[ \n\r]/.test(rest) ? rest.trim() : null;
}

const emptyBlock = (): ConflictBlock => ({ current: "", incoming: "", currentName: "", incomingName: "", raw: "" });

export function conflictPieces(text: string): ConflictPiece[] {
  type In = "text" | "current" | "base" | "incoming";
  const pieces: ConflictPiece[] = [];
  let plain = "";
  let at: In = "text";
  let block = emptyBlock();
  for (const line of lines(text)) {
    if (at === "text") {
      const name = marker(line, "<<<<<<<");
      if (name !== null) {
        block.currentName = name;
        block.raw += line;
        at = "current";
      } else plain += line;
      continue;
    }
    block.raw += line;
    if (at !== "incoming" && marker(line, "=======") !== null) at = "incoming";
    else if (at === "current" && marker(line, "|||||||") !== null) at = "base";
    else if (at === "incoming" && marker(line, ">>>>>>>") !== null) {
      block.incomingName = marker(line, ">>>>>>>")!;
      if (plain) pieces.push({ kind: "text", text: plain });
      plain = "";
      pieces.push({ kind: "block", block });
      block = emptyBlock();
      at = "text";
    } else if (at === "current") block.current += line;
    else if (at === "incoming") block.incoming += line;
  }
  // A block left unclosed is plain text.
  plain += block.raw;
  if (plain) pieces.push({ kind: "text", text: plain });
  return pieces;
}

export const blockCount = (text: string) => conflictPieces(text).filter((p) => p.kind === "block").length;

export type Region = "plain" | "current" | "incoming";

/** A row of the conflict view: a line, a marker line, or the actions above a conflict. */
export type ConflictRow =
  | { kind: "line"; number: number; text: string; region: Region }
  | { kind: "marker"; number: number; text: string; region: Region; note: string | null }
  | { kind: "actions"; index: number };

/** A conflicted file's rows, numbered as its lines are, and how many conflicts it has. */
export function conflictRows(text: string): { rows: ConflictRow[]; blocks: number } {
  const shown = (line: string) => line.replace(/[\r\n]+$/, "").replace(/\t/g, "    ");
  const rows: ConflictRow[] = [];
  let number = 0;
  let blocks = 0;
  for (const piece of conflictPieces(text)) {
    if (piece.kind === "text") {
      for (const l of lines(piece.text)) rows.push({ kind: "line", number: ++number, text: shown(l), region: "plain" });
      continue;
    }
    rows.push({ kind: "actions", index: blocks++ });
    // The marker lines as they are in the file; a base section (diff3) is passed over.
    let region: Region = "current";
    for (const l of lines(piece.block.raw)) {
      number++;
      const text = shown(l);
      const isMarker = ["<<<<<<<", "=======", ">>>>>>>", "|||||||"].some((m) => l.startsWith(m));
      if (l.startsWith("|||||||")) region = "plain";
      if (isMarker) {
        const note = l.startsWith("<<<<<<<") ? "(Current Change)" : l.startsWith(">>>>>>>") ? "(Incoming Change)" : null;
        const marked: Region = l.startsWith(">>>>>>>") ? "incoming" : l.startsWith("<<<<<<<") ? "current" : "plain";
        rows.push({ kind: "marker", number, text, region: marked, note });
        if (l.startsWith("=======")) region = "incoming";
      } else if (region !== "plain") rows.push({ kind: "line", number, text, region });
    }
  }
  return { rows, blocks };
}
