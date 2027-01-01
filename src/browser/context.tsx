// The Context page's browser sections (side.rs's Servers and Prototypes):
// dev servers the thread's agent started that still listen, to open or stop,
// and the project's canvases, to open on their board.
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { ProjectId, ThreadId } from "../ipc";
import { Button, CountBadge, Icon, Line, toast } from "../ui";
import { openBrowser, openCanvas } from "./wiring";

export interface ServerEntry {
  port: number;
  pid: number;
  command: string;
  place: string;
}

export interface CanvasEntry {
  name: string;
  dir: string;
  url: string;
  detail: string;
  platform: "mobile" | "web" | null;
}

/** Call `read` now and every `every` ms while mounted, keeping its last answer. */
function usePoll<T>(read: (() => Promise<T>) | null, every: number, key: unknown, empty: T): [T, () => void] {
  const [value, setValue] = useState<T>(empty);
  const [nudge, setNudge] = useState(0);
  useEffect(() => {
    if (!read) return setValue(empty);
    let live = true;
    const look = () =>
      read()
        .then((v) => live && setValue((old) => (JSON.stringify(old) === JSON.stringify(v) ? old : v)))
        .catch(() => {});
    look();
    const timer = window.setInterval(look, every);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [key, nudge]);
  return [value, () => setNudge((n) => n + 1)];
}

export const useCanvases = (project: ProjectId | null, every = 3000) =>
  usePoll<CanvasEntry[]>(project == null ? null : () => invoke("browser_canvases", { project }), every, project, [])[0];

export async function stopServer(project: ProjectId | null, server: ServerEntry) {
  try {
    await invoke("dev_server_stop", { project, pid: server.pid, port: server.port });
  } catch (error) {
    toast({ title: "Couldn't stop the server", detail: String(error), tone: "failed" });
  }
}

export const canvasGlyph = (c: CanvasEntry) => (c.platform === "web" ? "laptop" : "smartphone");

/** Dev servers the thread's agent started, still listening: "Servers" on the Context page. */
export function ThreadServers({ thread, project }: { thread: ThreadId | null; project: ProjectId | null }) {
  const [servers, again] = usePoll<ServerEntry[]>(thread == null ? null : () => invoke("thread_servers", { thread }), 2000, thread, []);
  if (!servers.length) return null;
  return (
    <>
      <div className="side-section">
        <span>Servers</span>
        <CountBadge count={servers.length} />
      </div>
      {servers.map((s) => (
        <div key={s.port} className="side-row clickable browser-server-row" role="button" onClick={() => void openBrowser(`http://localhost:${s.port}`)}>
          <span className="browser-server-dot" />
          <Line text={`localhost:${s.port}`} className="grow" />
          <span className="side-note">{`${s.command} · ${s.place}`}</span>
          <span className="browser-server-stop">
            <Button
              variant="ghost"
              size="xs"
              icon="stop"
              tooltip="Stop server"
              onClick={(e) => {
                e.stopPropagation();
                void stopServer(project, s).then(again);
              }}
            />
          </span>
        </div>
      ))}
    </>
  );
}

/** The project's prototyping canvases: "Prototypes" on the Context page. */
export function Prototypes({ project }: { project: ProjectId | null }) {
  const canvases = useCanvases(project);
  if (!canvases.length) return null;
  return (
    <>
      <div className="side-section">
        <span>Prototypes</span>
        <CountBadge count={canvases.length} />
      </div>
      {canvases.map((c) => (
        <div key={c.dir} className="side-row clickable" role="button" onClick={() => void openCanvas(c.dir)}>
          <Icon name={canvasGlyph(c)} size={14} className="muted" />
          <Line text={c.name} className="grow" />
          <span className="side-note">{c.detail}</span>
        </div>
      ))}
    </>
  );
}

export { usePoll };
