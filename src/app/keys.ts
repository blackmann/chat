// The window's keys, after whatever has focus had its say (a key a view
// handled is `defaultPrevented` and goes no further), as workspace.rs's
// on_key_down: the commands' bindings; typing with nothing taking keys
// starts the message in the composer; Escape lets go of what's selected and
// then stops the agent, as the transcript says it will.
import { ipc, isBusy, threadsStore } from "../ipc";
import { commandFor, runFrom } from "./commands";
import * as ws from "./workspace";

/** Whether keys go to something that takes text (or a terminal, or an editor). */
function typingTarget(element: Element | null): boolean {
  if (!element || element === document.body) return false;
  const e = element as HTMLElement;
  return e.isContentEditable || e.tagName === "INPUT" || e.tagName === "TEXTAREA" || e.tagName === "SELECT" || !!e.closest(".cm-editor, .xterm");
}

function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return;
  const c = commandFor(event);
  if (c) {
    if (runFrom("key", c.id)) event.preventDefault();
    return;
  }
  const focused = document.activeElement;
  const chat = ws.activeTab()?.kind.kind === "chat" && !ws.store.get().dashboard;
  const secondaryOnly = (navigator.platform.includes("Mac") ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey;
  if (chat && !typingTarget(focused)) {
    // Pasting with nothing else taking keys pastes into the composer.
    if (secondaryOnly && event.code === "KeyV") {
      ws.focusComposer();
      return;
    }
    // A printable key starts the message.
    if (!event.metaKey && !event.ctrlKey && event.key.length === 1 && !/[\u0000-\u001f]/.test(event.key)) {
      event.preventDefault();
      ws.typeInComposer(event.key);
      return;
    }
  }
  if (event.key !== "Escape" || typingTarget(focused)) return;
  if (ws.store.get().dashboard) {
    ws.closeDashboard();
    return;
  }
  const selection = getSelection();
  if (selection && !selection.isCollapsed) {
    selection.removeAllRanges();
    return;
  }
  const project = ws.store.get().project;
  const thread = ws.currentThread();
  if (project == null || thread == null) return;
  const summary = threadsStore(project).get()?.find((t) => t.id === thread);
  if (summary && isBusy(summary.state)) ipc.stopTurn(thread).catch(() => {});
}

/** On the Mac ⌘ V is the Edit menu's, and the page may hear only the paste
 *  it sends, never the key: with nothing taking text on the chat tab, that
 *  goes to the composer too. */
function onPaste(event: ClipboardEvent) {
  if (event.defaultPrevented || !event.clipboardData || typingTarget(document.activeElement) || typingTarget(event.target as Element | null)) return;
  if (ws.activeTab()?.kind.kind !== "chat" || ws.store.get().dashboard) return;
  const composer = document.querySelector<HTMLElement>('.pane[data-kind="chat"]:not([hidden]) .composer-input .cm-content');
  if (!composer) return;
  event.preventDefault();
  ws.focusComposer();
  // Handed on while its clipboard can still be read.
  composer.dispatchEvent(new ClipboardEvent("paste", { clipboardData: event.clipboardData, bubbles: true, cancelable: true }));
}

/** Start listening: once, as the app mounts. */
export function startKeys(): () => void {
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("paste", onPaste);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("paste", onPaste);
  };
}
