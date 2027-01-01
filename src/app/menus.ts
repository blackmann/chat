// Menu entries several menus share (chrome.rs): Open with, Reveal, links to
// a file on its remote, and opening something in a window of its own.
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { ipc, type Editors, type Path } from "../ipc";
import { isMac, toast, type MenuEntry, type MenuItem } from "../ui";

let editors: Editors | null = null;
let loading: Promise<Editors> | null = null;

/** The apps files open in, asked for once. */
export function loadEditors(): Promise<Editors> {
  loading ??= ipc
    .editors()
    .then((e) => (editors = e))
    .catch(() => (editors = { list: [], finder: null }));
  return loading;
}
loadEditors();

export const REVEAL = isMac ? "Reveal in Finder" : "Show in file manager";
export const TRASH = isMac ? "Trash" : "Recycle Bin";

const image = (path: Path | null) => (path ? convertFileSrc(path) : undefined);

/** The apps `path` can be opened in, each with its icon. A folder goes only to those that open folders. */
export function editorEntries(path: Path, dir: boolean): MenuEntry[] {
  const list = (editors?.list ?? []).filter((e) => !dir || e.folders);
  if (!list.length) return [{ label: "No editors found", disabled: true }];
  return list.map((e) => ({
    label: e.name,
    image: image(e.icon),
    icon: e.icon ? undefined : "external-link",
    onSelect: () => ipc.openWith(e.app, path).catch((error) => toast({ title: `Couldn't open in ${e.name}`, detail: String(error), tone: "failed" })),
  }));
}

/** "Open with", its apps in a submenu. */
export const openWithItem = (path: Path, dir: boolean): MenuItem => ({ label: "Open with", icon: "external-link", submenu: () => editorEntries(path, dir) });

export const revealItem = (path: Path): MenuItem => ({
  label: REVEAL,
  image: image(editors?.finder ?? null),
  icon: editors?.finder ? undefined : "folder-open",
  onSelect: () => ipc.revealPath(path).catch(() => {}),
});

/** Copy a link to `path` on its remote (the branch HEAD tracks, or HEAD's commit). */
export async function copyLink(path: Path, lines: [number, number] | null, permalink: boolean) {
  try {
    const url = await invoke<string>("git_remote_link", { file: path, lines, permalink });
    await writeText(url);
    toast({ title: permalink ? "Permalink copied" : "Link copied", detail: url, duration: 3000 });
  } catch (error) {
    toast({ title: "Couldn't copy a link", detail: String(error), tone: "failed" });
  }
}

/** "Copy link" and "Copy permalink", after a separator, for a file in a Git repository. */
export function linkEntries(path: Path, inRepo: boolean, lines: [number, number] | null = null): MenuEntry[] {
  if (!inRepo) return [];
  const one = lines && lines[0] === lines[1];
  const [link, permalink] = lines ? (one ? ["Copy link to line", "Copy permalink to line"] : ["Copy link to lines", "Copy permalink to lines"]) : ["Copy link", "Copy permalink"];
  return ["separator", { label: link, icon: "link", onSelect: () => copyLink(path, lines, false) }, { label: permalink, icon: "commit", onSelect: () => copyLink(path, lines, true) }];
}

/** A window of its own for a file or a thread. */
export function openDetached(params: { file?: Path; thread?: number; project?: number }) {
  const strings: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v != null) strings[k] = String(v);
  invoke<string>("open_detached_window", { params: strings }).catch((error) => toast({ title: "Couldn't open a window", detail: String(error), tone: "failed" }));
}
