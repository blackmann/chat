// Blame in diff panes (panes.rs's `diff_blame_for`): both sides of a thread's
// or Git's change to a file, as if each were the file, read in the
// background whenever the sides change. Shown after the cursor's row while
// the Blame toggle (shared with file tabs, on by default) is on.
import { useEffect, useState } from "react";
import { Store, useStore, type Path } from "../ipc";
import type { BlameEntry } from "../editor";
import { blameLookup, blameText, type Blame } from "./ipc";

/** The file header's Blame toggle: one for every file tab and diff, as the old app had it. */
export const blameShown = new Store<boolean>(true);
export const useBlameShown = () => useStore(blameShown);

/** Blame for a diff's sides, or undefined until read (and outside a repository). */
export function useDiffBlame(file: Path | null, old: string | null, now: string | null) {
  const [read, setRead] = useState<{ old: Blame | null; new: Blame | null } | null>(null);
  useEffect(() => {
    setRead(null);
    if (!file || now == null) return;
    let live = true;
    // A new file has no old side worth blaming.
    Promise.all([old ? blameText(file, old).catch(() => null) : null, blameText(file, now).catch(() => null)]).then(([o, n]) => live && setRead({ old: o, new: n }));
    return () => {
      live = false;
    };
  }, [file, old, now]);
  if (!read || (!read.old && !read.new)) return undefined;
  const sides = { old: blameLookup(read.old), new: blameLookup(read.new) };
  return (side: "old" | "new", line: number): BlameEntry | null => sides[side](line);
}
