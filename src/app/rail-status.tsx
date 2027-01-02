// What's going on, over the pill at the foot of the rail (chrome.rs's
// rail_status): threads at work (hover for the list, working.rs), the
// agent's usage limit as a battery, language servers and missions.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useWorking, type WorkingEntry } from "../ipc";
import { Icon, overlayRoot, place, Spinner, useCover } from "../ui";
import { useCurrent } from "./current";
import { goToThread, openTab } from "./workspace";
import { ServersButton } from "../lsp";
import { LimitBattery } from "../usage";
import { MissionsButton } from "../missions";

/** Resting on the trigger this long opens the list; leaving, it waits this long to let the pointer cross. */
const OPEN_DELAY = 150;
const CLOSE_GRACE = 250;

export function RailStatus() {
  const working = useWorking();
  const agent = useCurrent().thread?.meta.agent;
  return (
    <div className="rail-status">
      {working.length > 0 && <Working entries={working} />}
      <LimitBattery agent={agent} />
      <ServersButton onViewLogs={(name, root) => openTab({ kind: "server_log", name, root })} />
      <MissionsButton />
    </div>
  );
}

function Working({ entries }: { entries: WorkingEntry[] }) {
  const [open, setOpen] = useState(false);
  const inside = useRef({ trigger: false, list: false });
  const timer = useRef(0);
  const trigger = useRef<HTMLDivElement>(null);
  const hover = (where: "trigger" | "list", on: boolean) => {
    inside.current[where] = on;
    const want = inside.current.trigger || inside.current.list;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(want), want ? OPEN_DELAY : CLOSE_GRACE);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (
    <>
      <div
        ref={trigger}
        className="rail-working"
        data-open={open || undefined}
        onPointerEnter={() => hover("trigger", true)}
        onPointerLeave={() => hover("trigger", false)}
        aria-label={`${entries.length} working`}
      >
        <Spinner size={entries.length > 1 ? 22 : 16} />
        {entries.length > 1 && <span className="rail-working-count">{entries.length}</span>}
      </div>
      {open && trigger.current && createPortal(<WorkingList entries={entries} anchor={trigger.current} onHover={(on) => hover("list", on)} onPick={() => { inside.current.list = false; setOpen(false); }} />, overlayRoot())}
    </>
  );
}

/** How long a thread has been at it, briefly: `38s`, `6m`, `1h 12m`. */
export function shortDuration(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m`;
  return `${Math.floor(secs / 3600)}h ${Math.floor((secs % 3600) / 60)}m`;
}

function WorkingList({ entries, anchor, onHover, onPick }: { entries: WorkingEntry[]; anchor: Element; onHover: (on: boolean) => void; onPick: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const { thread } = useCurrent();
  const [, tick] = useState(0);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useCover(list);
  // The times keep up while it's open.
  useEffect(() => {
    const t = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    const el = list.current!;
    const box = anchor.getBoundingClientRect();
    const p = place(box, { width: el.offsetWidth, height: el.offsetHeight }, { side: "right", align: "end", gap: 6 });
    setAt({ left: p.left, top: p.top });
  }, [entries.length]);
  const waiting = entries.filter((e) => e.waiting).length;
  const now = Date.now();
  return (
    <div
      ref={list}
      className="working-popover"
      style={{ left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}
      onPointerEnter={() => onHover(true)}
      onPointerLeave={() => onHover(false)}
    >
      {entries.map((e, n) => (
        <div key={e.thread} style={{ display: "contents" }}>
          {n === 0 && e.waiting && <div className="working-heading">Waiting for you</div>}
          {n === waiting && (
            <>
              {waiting > 0 && <div className="working-rule" />}
              <div className="working-heading">Working</div>
            </>
          )}
          <div
            className="working-row"
            role="button"
            onClick={() => {
              onPick();
              goToThread(e.project, e.thread);
            }}
          >
            <span className="working-mark">{e.waiting ? <Icon name="circle-dot" size={13} className="blue" /> : <Spinner size={11} />}</span>
            <span className="working-title">{e.title}</span>
            {thread?.meta.id === e.thread && <span className="working-here" />}
            <span className="working-project">{e.project_name}</span>
            {e.since != null && <span className="working-since">{shortDuration(now - e.since)}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}
