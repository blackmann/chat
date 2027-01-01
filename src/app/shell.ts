// What the shell offers the views others build (chat, composer, git,
// editor): open tabs, go to threads, pop things out, provide a command's
// meaning while mounted, take Finder drops. Stable names; README-contracts.md.
import type { Path, ProjectId, Row, ThreadId } from "../ipc";
import { revealInFile } from "./file-tab";
import { openDetached } from "./menus";
import { goToThread, openTab, type OpenOptions } from "./workspace";

export type { TabKind } from "./tabs";
export type { OpenOptions, Reveal } from "./workspace";
export { openTab, replaceTab, closeTab, activeTab, currentThread, focusComposer, goToThread, newThread, selectThread, selectProject, showSide } from "./workspace";
export { provide, run as runCommand, keysFor } from "./commands";
export { onDrop } from "./drops";
export { openDetached } from "./menus";
export { revealInFile, unsaved } from "./file-tab";
export { reportLayers } from "./layers";

/** A file in a tab, at `lines` (1-based, inclusive) when given; a jump Back returns from. */
export function openFile(path: Path, lines?: [number, number] | null, opts: OpenOptions = {}) {
  openTab({ kind: "file", path }, { jump: true, ...opts });
  if (lines) revealInFile(path, lines);
}

/** The current thread's change to a file. */
export const openDiff = (path: Path) => openTab({ kind: "diff", path }, { jump: true });
/** A subagent's transcript, by the tool call that started it. */
export const openSubagent = (toolId: string) => openTab({ kind: "subagent", id: toolId });
/** A hand-off's child thread, in a tab with its own composer. */
export const openHandoff = (row: Row) => openTab({ kind: "thread", row });
/** A thread in a window of its own. */
export const popOutThread = (thread: ThreadId, project?: ProjectId) => openDetached({ thread, project });
/** A file in a window of its own. */
export const popOutFile = (path: Path) => openDetached({ file: path });
/** Go to a thread anywhere, scrolled to a search hit when given. */
export const showThread = (project: ProjectId, thread: ThreadId, hit?: { block: number; nth: number }) => goToThread(project, thread, hit);
