// The chat tab and the transcripts beside it.
//
// For the shell (src/app):
// - <ChatView threadId active actions escInterrupts/> — the chat tab. `actions`
//   (all optional, see ChatActions in context.tsx) is how it opens things:
//   openFile(path, lines), openDiff(thread, path), diffMenu(thread, path),
//   openSubagent(thread, toolId), openThread(row), openChild(row),
//   openCanvas(folder), reviewChanges(thread), threadTitle(row), canvas(folder).
//   While `active`, ⌘F / ⌘G / ⇧⌘G (find in thread) and ⌘L (comment on the
//   selection) are its own; Escape-to-interrupt stays the shell's (app/keys.ts)
//   unless `escInterrupts`.
// - <ThreadPane row actions/> — a hand-off's child in a tab (TabKind::Thread).
// - <SubagentView threadId toolId actions/> — a subagent's transcript (TabKind::Subagent).
// - revealParagraph(thread, block, nth, query) — a content search result:
//   call after showing the thread; it's scrolled to and flashed once drawn.
// - composerBus — how the chat and a thread's composer talk (bus.ts).
export { ChatView, threadFind, type ChatViewProps } from "./chat-view";
export { SubagentView, ThreadPane } from "./panes";
export { revealParagraph } from "./find";
export { composerBus, useDraft, type ComposerHandle } from "./bus";
export type { ChatActions } from "./context";
export { clock, duration, activitySummary, rowPlan } from "./model";
