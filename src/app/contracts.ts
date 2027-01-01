// What the app shell hands the views other parts build, and what it offers
// them back (README-contracts.md says more). Kept apart from the shell's own
// modules so a view can import it without pulling the shell in.
import type { ProjectId, Row, ThreadId } from "../ipc";
import type { Reveal } from "./workspace";

/** `ChatView`, exported from src/chat/index.ts(x): the chat tab's content. */
export interface ChatViewProps {
  threadId: ThreadId;
  projectId: ProjectId;
  /** The chat tab is on show. It stays mounted while another tab shows, hidden. */
  active: boolean;
  /** A thread-search hit to scroll to; act when `seq` changes and `thread` is this one. */
  reveal: Reveal | null;
  /** In a window of its own (no rail, no side panel). */
  detached?: boolean;
}

/** `SubagentView`, optionally exported from src/chat: a subagent's transcript tab. */
export interface SubagentViewProps {
  threadId: ThreadId;
  /** The id of the tool call that started it. */
  toolId: string;
  active: boolean;
}

/** `HandoffView`, optionally exported from src/chat: a hand-off's child thread in a tab, with its own composer. */
export interface HandoffViewProps {
  row: Row;
  projectId: ProjectId;
  active: boolean;
}

/** `ChangesPage`, exported from src/git/index.ts(x): the side panel's Changes page. */
export interface ChangesPageProps {
  /** The project's folders, its own first. */
  folders: string[];
  projectId: ProjectId;
}

/** `GitTabView`, optionally exported from src/git: the git tab kinds' content. */
export interface GitTabProps {
  kind:
    | { kind: "git_diff"; path: string; staged: boolean }
    | { kind: "commits"; root: string }
    | { kind: "commit_diff"; root: string; sha: string; path: string }
    | { kind: "git_output"; root: string };
  active: boolean;
}
