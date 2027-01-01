// A window of its own for one thing (detached.rs): a file, or a thread, under
// a plain title bar. Its URL says what (`?window=detached&file=…` or
// `&thread=<id>&project=<id>`).
import { useEffect } from "react";
import { ipc, useProjects, useThread } from "../ipc";
import { EmptyState, FileIcon, Icon, Overlays } from "../ui";
import { ChatView } from "./content";
import { chatActions } from "./actions";
import { home } from "./env";
import { FileTab } from "./file-tab";
import { tilde } from "./tabs";
import { params } from "./workspace";

export function Detached() {
  const file = params.get("file");
  const threadParam = params.get("thread");
  const thread = threadParam != null ? Number(threadParam) : null;
  return (
    <div className="app detached">
      <div className="titlebar detached-titlebar" data-tauri-drag-region="deep">
        {file ? <FileTitle path={file} /> : thread != null ? <ThreadTitle thread={thread} /> : <span>Chat</span>}
      </div>
      <div className="detached-body">
        <div className="sheet">
          {file ? (
            <FileTab tabId={-1} path={file} active />
          ) : thread != null ? (
            <DetachedThread thread={thread} />
          ) : (
            <EmptyState icon="sparkle" title="Nothing to show" />
          )}
        </div>
      </div>
      <Overlays />
    </div>
  );
}

function FileTitle({ path }: { path: string }) {
  useEffect(() => {
    document.title = path.split("/").pop() ?? "Chat";
  }, [path]);
  return (
    <span className="detached-title">
      <FileIcon path={path} size={13} />
      <span className="detached-name">{path.split("/").pop()}</span>
      <span className="detached-detail">{tilde(path.slice(0, path.lastIndexOf("/")), home)}</span>
    </span>
  );
}

function ThreadTitle({ thread }: { thread: number }) {
  const view = useThread(thread);
  const projects = useProjects();
  const project = projects.find((p) => p.id === view?.meta.project);
  return (
    <span className="detached-title">
      <Icon name="message" size={13} className="muted" />
      <span className="detached-name">{view?.meta.title || "Thread"}</span>
      {project && <span className="detached-detail">{project.name}</span>}
    </span>
  );
}

function DetachedThread({ thread }: { thread: number }) {
  const view = useThread(thread);
  // This window shows the thread: it's read here, and its agent starts.
  useEffect(() => {
    ipc.showThread(thread).catch(() => {});
  }, [thread]);
  if (!view) return null;
  return (
    <ChatView threadId={thread} active actions={chatActions} escInterrupts />
  );
}
