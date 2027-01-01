// Where everything goes as the two panels fold, from layout.rs: the project
// rail stays put, the threads panel and the inspector fold independently,
// and the chat's column and the title stay where they were while they do.
import { isMac } from "../ui";

export const RAIL = 52;
/** Where the title bar's content starts: clear of macOS's window buttons. */
export const TITLE_PADDING = isMac ? 80 : 12;
/** The minimize, maximize and close buttons other systems get at the title bar's end. */
export const WINDOW_BUTTONS = isMac ? 0 : 102;
/** The least room the title bar's controls need on either side of the title. */
const CONTROLS: [number, number] = [100, 118];
/** The gap between the workspace and the window's edge once the inspector folds. */
export const RIM = 6;
export const CURVE = 16;
/** The messages' column (chat.rs's COLUMN). */
export const COLUMN = 760;
/** How the panels' folds run: out on a quart, a little quicker going than coming. */
export const FOLD_OPEN_MS = 355;
export const FOLD_CLOSE_MS = 310;
export const easeOutQuart = (t: number) => 1 - Math.pow(1 - t, 4);

export interface Layout {
  /** Where the messages' text starts, whichever tab shows. */
  column: number;
  /** From 0 to 1 as the title turns into a row of tabs. */
  tabbed: number;
  rim: number;
  width: number;
  /** The panels' shown widths. */
  left: number;
  right: number;
  /** The chat's side margins, which stand in for a folding panel so the column holds still. */
  insetLeft: number;
  insetRight: number;
  /** The panels' full widths, squeezed to fit a narrow window. */
  widths: [number, number];
  progress: [number, number];
}

export function layout(width: number, widths: [number, number], progress: [number, number], chat: boolean, tabbed = 0): Layout {
  // Keep at least 420px for the editor, and both preferred widths, so they
  // come back when a narrow window grows again.
  const space = width - RAIL;
  const available = Math.max(space - 420, 440);
  const excess = Math.max(widths[0] + widths[1] - available, 0);
  const flex = Math.max(widths[0] + widths[1] - 440, 1);
  const left = widths[0] - (excess * (widths[0] - 200)) / flex;
  const right = widths[1] - (excess * (widths[1] - 240)) / flex;
  // On smaller windows the conversation gets room before margins do.
  const reading = Math.min(1, Math.max(0, (space - 620) / (left + right)));
  const rim = RIM * (1 - progress[1]);
  const insetLeft = left * (1 - progress[0]) * reading;
  const insetRight = Math.max(right * (1 - progress[1]) * reading - rim, 0);
  const start = RAIL + left * progress[0] + insetLeft;
  const room = width - right * progress[1] - rim - insetRight - start;
  return {
    column: start + Math.max((room - COLUMN) / 2, 0) + 20,
    tabbed,
    rim,
    width,
    left: left * progress[0],
    right: right * progress[1],
    insetLeft: chat ? insetLeft : 0,
    insetRight: chat ? insetRight : 0,
    widths: [left, right],
    progress,
  };
}

/** How wide the title bar's controls are, before and after the title. */
export function controls(l: Layout): [number, number] {
  return [Math.max(RAIL + l.left - TITLE_PADDING, CONTROLS[0]), Math.max(l.right + l.rim - WINDOW_BUTTONS, CONTROLS[1])];
}

/** How far the workspace reaches past the title on each side, under the controls. */
function steps(l: Layout): [number, number] {
  return [Math.max(TITLE_PADDING + CONTROLS[0] - RAIL - l.left, 0), Math.max(CONTROLS[1] + WINDOW_BUTTONS - l.right - l.rim, 0)];
}

/** The curves joining title and workspace on each side. Two share each step,
 *  one turning in and one out, so they grow from nothing as a panel folds. */
export function curves(l: Layout): [number, number] {
  const [a, b] = steps(l);
  return [Math.min(a / 2, CURVE), Math.min(b / 2, CURVE)];
}

/** The space before the title. On its own it starts where the messages do, so
 *  folding a panel moves neither; tabs start at the edge, for room. */
export function titleInset(l: Layout): number {
  const aligned = Math.max(l.column - TITLE_PADDING - controls(l)[0], 16);
  return aligned + (16 - aligned) * l.tabbed;
}

/** Everything the chrome reads as CSS variables, in px. */
export function variables(l: Layout): Record<string, string> {
  const [controlsLeft, controlsRight] = controls(l);
  const [curveLeft, curveRight] = curves(l);
  const px = (n: number) => `${Math.round(n * 100) / 100}px`;
  return {
    "--left": px(l.left),
    "--right": px(l.right),
    "--left-full": px(l.widths[0]),
    "--right-full": px(l.widths[1]),
    "--left-t": String(l.progress[0]),
    "--right-t": String(l.progress[1]),
    "--left-slide": px(-23 * (1 - l.progress[0])),
    "--right-slide": px(-23 * (1 - l.progress[1])),
    "--inset-left": px(l.insetLeft),
    "--inset-right": px(l.insetRight),
    "--rim": px(l.rim),
    "--controls-left": px(controlsLeft),
    "--controls-right": px(controlsRight),
    "--curve-left": px(curveLeft),
    "--curve-right": px(curveRight),
    "--title-inset": px(titleInset(l)),
  };
}
