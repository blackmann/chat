// What the chat views open things through (src/chat's ChatActions), wired to
// the shell. In a window of its own the same asks go to the main window,
// whose tabs they land in and which comes forward (workspace.rs's open).
import type { ChatActions } from "../chat";
import { ipc, projectsStore, threadsStore, type MainAsk } from "../ipc";
import { openCanvas } from "../browser";
import type { MenuEntry } from "../ui";
import { linkEntries, openWithItem } from "./menus";
import { local, projectOf } from "./popouts";
import { openFile } from "./shell";
import * as ws from "./workspace";

/** Do what was asked, in this (the main) window. */
export async function perform(ask: MainAsk) {
  switch (ask.do) {
    case "file":
      return void openFile(ask.path, ask.lines);
    case "diff":
    case "subagent": {
      // Both are the showing thread's: it shows first when the ask came from another's window.
      const project = ws.currentThread() === ask.thread ? null : projectOf(ask.thread);
      if (project != null) await ws.goToThread(project, ask.thread);
      return void (ask.do === "diff" ? ws.openTab({ kind: "diff", path: ask.path }, { jump: true }) : ws.openTab({ kind: "subagent", id: ask.tool }));
    }
    case "thread": {
      const place = await ipc.threadPlace(ask.row).catch(() => null);
      if (place) await ws.goToThread(place.project, place.thread);
      return;
    }
    case "child":
      return void ws.openTab({ kind: "thread", row: ask.row });
    case "canvas":
      return void openCanvas(ask.folder);
    case "changes":
      if (!(ws.store.get().sideOpen && ws.store.get().side === "changes")) ws.showSide("changes");
  }
}

function send(ask: MainAsk) {
  if (!ws.isDetached) return void perform(ask);
  // A file this window holds shows here.
  if (ask.do === "file" && local.showFile?.(ask.path, ask.lines)) return;
  ipc.popoutOpen(ask).catch(() => {});
}

export const chatActions: ChatActions = {
  openFile: (path, lines) => send({ do: "file", path, lines: lines ?? null }),
  openDiff: (thread, path) => send({ do: "diff", thread, path }),
  // The row's menu, as chrome.rs's diff_menu: the file, the apps it opens in, links to it on its remote.
  diffMenu: (_thread, path, about) => {
    const entries: MenuEntry[] = [{ label: "View file", icon: "file-code", disabled: !about.file, onSelect: () => send({ do: "file", path, lines: null }) }];
    if (about.file) entries.push(openWithItem(path, false), ...linkEntries(path, about.repo));
    return entries;
  },
  openSubagent: (thread, tool) => send({ do: "subagent", thread, tool }),
  openThread: (row) => send({ do: "thread", row }),
  openChild: (row) => send({ do: "child", row }),
  openCanvas: (folder) => send({ do: "canvas", folder }),
  reviewChanges: () => send({ do: "changes" }),
  threadTitle: (row) => {
    for (const p of projectsStore.get()) {
      const t = threadsStore(p.id).get()?.find((t) => t.row === row);
      if (t) return t.title;
    }
    return null;
  },
};
