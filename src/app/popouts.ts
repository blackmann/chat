// Windows of their own, from a main window's side (detached.rs's show_tab,
// attach, drop_on_strip): a file or thread goes out to the window already
// holding it, or a new one, and leaves its tab here; one coming back opens
// here again. The windows themselves are detached.tsx; popouts.rs knows who
// holds what.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ipc, onWindow, projectsStore, threadStore, threadsStore, type Path, type PopTab, type ProjectId, type ThreadId } from "../ipc";
import { toast } from "../ui";
import type { TabKind } from "./tabs";
import * as ws from "./workspace";

/** What windows of their own hold, as the backend last said (the main window's copy). */
let held: PopTab[] = [];

/** Start following what windows of their own hold, so files open in one come forward rather than open here too. */
export function followPopouts(): () => void {
  ws.elsewhere.holds = (kind) => kind.kind === "file" && held.some((t) => t.kind === "file" && t.path === kind.path);
  ws.elsewhere.show = (kind) => {
    if (kind.kind === "file") void ipc.popoutShow({ kind: "file", path: kind.path }).catch(() => {});
  };
  ipc.popoutsHeld().then((now) => (held = now), () => {});
  return onWindow("popouts", (now) => {
    const before = held;
    held = now;
    // A file that went to a window some other way (its tab here dropped on one) leaves its tab here: moved, not copied.
    for (const tab of now) {
      if (tab.kind !== "file" || before.some((t) => sameTab(t, tab))) continue;
      const id = mainTab(tab);
      if (id != null) void ws.mayClose(id).then((ok) => ok && ws.closeTab(id, { force: true }));
    }
  });
}

/** What a window of its own does itself when its thread opens a file it holds (detached.tsx sets it). */
export const local: { showFile: ((path: Path, lines: [number, number] | null) => boolean) | null } = { showFile: null };

export const sameTab = (a: PopTab, b: PopTab) => (a.kind === "file" ? b.kind === "file" && a.path === b.path : b.kind === "thread" && a.thread === b.thread);

/** This window's label, for `into`. */
export const here = () => getCurrentWindow().label;

/** The project holding `thread`, as far as this window knows. */
export function projectOf(thread: ThreadId): ProjectId | null {
  const meta = threadStore(thread).get()?.meta;
  if (meta) return meta.project;
  for (const p of projectsStore.get()) if (threadsStore(p.id).get()?.some((t) => t.id === thread)) return p.id;
  return null;
}

/** The main window's tab showing what `tab` does, if any. */
function mainTab(tab: PopTab): number | null {
  const v = ws.view();
  const found = v?.tabs.find((t) =>
    tab.kind === "file"
      ? t.kind.kind === "file" && t.kind.path === tab.path
      : t.kind.kind === "thread" && threadsStore(ws.store.get().project ?? -1).get()?.find((s) => s.row === (t.kind as { row: number }).row)?.id === tab.thread,
  );
  return found?.id ?? null;
}

/** Show `tab` in a window of its own (`at`: the screen point a tab was let go
 *  at). Its tab here asks about unsaved edits first, and goes. */
export async function popOut(tab: PopTab, opts: { into?: string | null; at?: [number, number] | null } = {}) {
  const id = ws.isDetached ? null : mainTab(tab);
  // An editor's edits are this window's: written (or asked about) before the file leaves.
  if (id != null && !(await ws.mayClose(id))) return;
  try {
    await ipc.popoutShow(tab, opts.into, opts.at);
  } catch (error) {
    toast({ title: "Couldn't open a window", detail: String(error), tone: "failed" });
    return;
  }
  if (id != null) await ws.closeTab(id, { force: true });
}

/** A main-window tab's kind as a window's tab, where it can be one. */
export async function popTabOf(kind: TabKind): Promise<PopTab | null> {
  if (kind.kind === "file") return { kind: "file", path: kind.path };
  if (kind.kind !== "thread") return null;
  const place = await ipc.threadPlace(kind.row).catch(() => null);
  return place ? { kind: "thread", thread: place.thread } : null;
}

/** A main-window tab out into a window of its own (at the screen point `at` when torn off there). */
export async function popOutTab(kind: TabKind, at?: [number, number]) {
  const tab = await popTabOf(kind);
  if (tab) await popOut(tab, { at: at ?? null });
}

/** Files dropped on the strip: a tab each here, taken out of any window of their own. */
export function takeFiles(paths: Path[]) {
  for (const path of paths) {
    ipc.popoutRelease({ kind: "file", path }).catch(() => false);
    ws.openTab({ kind: "file", path }, { here: true });
  }
}

/** Something coming back from its window (Move to main window). */
export function attached(tab: PopTab) {
  if (tab.kind === "file") {
    ws.openTab({ kind: "file", path: tab.path }, { here: true });
    return;
  }
  const project = projectOf(tab.thread);
  if (project != null) void ws.goToThread(project, tab.thread);
}

/** ⌘ ⇧ N: a window of its own with a new thread (in `project`, else the main window's). */
export async function newThreadWindow(project: ProjectId | null = ws.store.get().project) {
  try {
    const thread = await ipc.freshThread(project);
    await ipc.popoutShow({ kind: "thread", thread });
  } catch (error) {
    toast({ title: "Couldn't open a window", detail: String(error), tone: "failed" });
  }
}
