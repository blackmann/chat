/*
 * A terminal tab: the shell's screen, the find bar over its top corner, and a
 * line when the shell has ended. The screen outlives the view; closing the
 * tab is `disposeTerminal(id)`.
 */
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type KeyboardEvent } from "react";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { Icon } from "../ui/icon";
import { isMac } from "../ui/keys";
import { findLabel } from "./logic";
import { terminalSession, type Fonts } from "./session";

export { disposeTerminal } from "./session";
export { terminalBusy } from "./api";

interface Props {
  /** The shell's, kept while the tab is open: one per project folder. */
  id: string;
  cwd: string;
  /** The tab on show: it takes focus. */
  active: boolean;
  /** Override the settings' terminal_font and terminal_size, which come through CSS otherwise. */
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: string | number;
  /** The title a program sets (OSC 0/2). */
  onTitle?: (title: string) => void;
  onExit?: (code: number) => void;
}

export function TerminalView({ id, cwd, active, fontFamily, fontSize, fontWeight, onTitle, onExit }: Props) {
  const session = terminalSession(id, cwd);
  const host = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const state = useSyncExternalStore(session.subscribe, () => session.state);

  useLayoutEffect(() => session.attach(host.current!), [session]);

  useEffect(() => session.setFonts({ family: fontFamily, size: fontSize, weight: fontWeight } satisfies Fonts), [session, fontFamily, fontSize, fontWeight]);

  useEffect(() => {
    if (active) session.focus();
  }, [session, active]);

  const title = useRef(onTitle);
  title.current = onTitle;
  useEffect(() => {
    if (state.title) title.current?.(state.title);
  }, [state.title]);

  const exited = useRef(onExit);
  exited.current = onExit;
  useEffect(() => {
    if (state.exit !== null) exited.current?.(state.exit);
  }, [state.exit]);

  // ⌘ F and the like, pressed in the screen, land in the find bar.
  useEffect(() => {
    session.onFindKey = (action) => {
      if (action === "find") {
        session.openFind();
        requestAnimationFrame(() => input.current?.select());
      } else if (session.state.find.open) {
        session.step(action === "find-next");
      }
    };
    return () => void (session.onFindKey = null);
  }, [session]);

  // Links open on ⌘-click (Ctrl off the Mac): the pointer only says so while it's held.
  const wrapper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const held = (event: globalThis.KeyboardEvent | MouseEvent) => {
      const on = isMac ? event.metaKey : event.ctrlKey;
      wrapper.current?.toggleAttribute("data-link-key", on);
      session.setLinkKey(on);
    };
    const release = () => {
      wrapper.current?.removeAttribute("data-link-key");
      session.setLinkKey(false);
    };
    window.addEventListener("keydown", held, true);
    window.addEventListener("keyup", held, true);
    window.addEventListener("mousemove", held, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", held, true);
      window.removeEventListener("keyup", held, true);
      window.removeEventListener("mousemove", held, true);
      window.removeEventListener("blur", release);
      release();
    };
  }, [active]);

  const findKey = (event: KeyboardEvent<HTMLInputElement>) => {
    const secondary = isMac ? event.metaKey : event.ctrlKey;
    const key = event.key.toLowerCase();
    let handled = true;
    if (event.key === "Enter") session.step(!event.shiftKey);
    else if (event.key === "Escape") session.closeFind();
    else if (secondary && key === "g") session.step(!event.shiftKey);
    else if (!isMac && event.key === "F3") session.step(!event.shiftKey);
    else if (isMac ? event.metaKey && key === "f" : event.ctrlKey && event.shiftKey && key === "f") input.current?.select();
    else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const { find } = state;
  return (
    <div ref={wrapper} className="terminal">
      {state.exit !== null && !state.error && <div className="terminal-ended">Shell exited · close this tab to start again</div>}
      {/* A shell that never started says so in place of its screen, as the old pane did; the host stays for the session. */}
      {state.error && <EmptyState icon="terminal" title="Could not start terminal" detail={state.error} />}
      <div ref={host} className="terminal-host" hidden={!!state.error} />
      {find.open && (
        <div className="terminal-find">
          <label className="terminal-find-field">
            <Icon name="search" size={14} className="terminal-find-icon" />
            <input
              ref={input}
              autoFocus
              spellCheck={false}
              placeholder="Find in terminal"
              value={find.query}
              onChange={(event) => session.setQuery(event.target.value)}
              onKeyDown={findKey}
            />
          </label>
          <span className="terminal-find-count">{findLabel(find.query, find.index, find.count)}</span>
          <Button variant="ghost" size="sm" icon="chevron-up" tooltip="Previous match" keys="shift-enter" onClick={() => session.step(false)} />
          <Button variant="ghost" size="sm" icon="chevron-down" tooltip="Next match" keys="enter" onClick={() => session.step(true)} />
          <Button variant="ghost" size="sm" icon="x" tooltip="Close" keys="escape" onClick={() => session.closeFind()} />
        </div>
      )}
    </div>
  );
}
