// What the chat views open things through (src/chat's ChatActions), wired to the shell.
import type { ChatActions } from "../chat";
import { ipc, projectsStore, threadsStore } from "../ipc";
import { toast } from "../ui";
import { openFile } from "./shell";
import * as ws from "./workspace";

export const chatActions: ChatActions = {
  openFile: (path, lines) => openFile(path, lines ?? null),
  openDiff: (_thread, path) => void ws.openTab({ kind: "diff", path }, { jump: true }),
  openSubagent: (_thread, tool) => void ws.openTab({ kind: "subagent", id: tool }),
  openThread: (row) => {
    ipc
      .threadPlace(row)
      .then((place) => place && ws.goToThread(place.project, place.thread))
      .catch(() => {});
  },
  openChild: (row) => void ws.openTab({ kind: "thread", row }),
  openCanvas: () => toast({ title: "Canvases are coming to this build.", duration: 3000 }),
  reviewChanges: () => {
    if (!(ws.store.get().sideOpen && ws.store.get().side === "changes")) ws.showSide("changes");
  },
  threadTitle: (row) => {
    for (const p of projectsStore.get()) {
      const t = threadsStore(p.id).get()?.find((t) => t.row === row);
      if (t) return t.title;
    }
    return null;
  },
};
