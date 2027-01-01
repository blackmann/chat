// What the app reads once at start: the home folder (paths are shown from
// it, as `~/…`), and which files are known to be gone (their tabs go stale).
import { homeDir } from "@tauri-apps/api/path";
import { Store, useStore, type Path } from "../ipc";

export let home: string | null = null;

export async function initEnv() {
  home = await homeDir().catch(() => null);
  if (home) home = home.replace(/\/$/, "");
}

/** Files a tab shows that are no longer on disk. */
export const missing = new Store<ReadonlySet<Path>>(new Set());
export const useMissing = () => useStore(missing);
export function setMissing(path: Path, gone: boolean) {
  const now = missing.get();
  if (now.has(path) === gone) return;
  const next = new Set(now);
  if (gone) next.add(path);
  else next.delete(path);
  missing.set(next);
}
