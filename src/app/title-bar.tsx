// The title bar, as chrome.rs's `title`: the threads toggle, back and
// forward and "✦ Chat" over the rail and the threads; then the project's
// name and its tabs, on a sheet that curves into the workspace below; and
// the side panel's switcher over the inspector.
import { Button, Icon, Tooltip } from "../ui";
import { keysFor } from "./commands";
import { useCurrent, useGit } from "./current";
import { TabStrip } from "./tab-strip";
import { goBack, goForward, useCanNavigate } from "./navigation";
import { showSide, SIDE_TITLE, SIDES, toggleDashboard, toggleThreads, type Side } from "./workspace";

export function TitleBar() {
  const { ws, project } = useCurrent();
  const dashboard = ws.dashboard;
  const [back, forward] = useCanNavigate();
  return (
    <div className="titlebar" data-tauri-drag-region="deep">
      <div className="title-controls">
        <Button
          variant="ghost"
          size="lg"
          icon="panel-left"
          iconSize={15}
          tooltip="Toggle threads"
          keys={keysFor("toggle_threads")}
          selected={!ws.threadsOpen}
          onClick={toggleThreads}
        />
        <Button variant="ghost" size="md" icon="chevron-left" tooltip="Go back" keys={keysFor("go_back")} disabled={!back} onClick={() => goBack()} />
        <Button variant="ghost" size="md" icon="chevron-right" tooltip="Go forward" keys={keysFor("go_forward")} disabled={!forward} onClick={() => goForward()} />
        <Tooltip content={dashboard ? "Back to threads" : "Usage dashboard"}>
          <button type="button" className="brand" data-on={dashboard || undefined} onClick={toggleDashboard}>
            <Icon name="sparkle" size={14} className="brand-mark" />
            <span>Chat</span>
          </button>
        </Tooltip>
      </div>
      <div className="title-crumb">
        <div className="title-joint" data-side="left">
          <div />
        </div>
        <div className="title-joint" data-side="right">
          <div />
        </div>
        {dashboard ? (
          <div className="title-overview">Overview</div>
        ) : (
          <>
            {project && (
              <Tooltip content={project.name}>
                <div className="title-project">{project.name}</div>
              </Tooltip>
            )}
            <TabStrip />
          </>
        )}
      </div>
      {!dashboard && (
        <div className="title-end">
          <SideSwitcher />
        </div>
      )}
    </div>
  );
}

const SIDE_ICON = { context: "asterisk", changes: "branch", files: "files" } as const;

/** The inspector's pages, as side.rs's side_switcher: the one showing is lit; Changes has a dot while there are any. */
function SideSwitcher() {
  const { ws, roots } = useCurrent();
  const snapshots = useGit(roots);
  const changed = snapshots.some((s) => !!s?.entries.length);
  return (
    <div className="side-switcher" role="tablist" aria-label="Side panel">
      {SIDES.map((side: Side, i) => (
        <Tooltip key={side} content={SIDE_TITLE[side]} keys={`secondary-${i + 1}`}>
          <button
            type="button"
            role="tab"
            className="side-switch"
            aria-selected={ws.sideOpen && ws.side === side}
            data-on={(ws.sideOpen && ws.side === side) || undefined}
            onClick={() => showSide(side)}
          >
            <Icon name={SIDE_ICON[side]} size={14} />
            {side === "changes" && changed && <span className="side-switch-dot" />}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}
