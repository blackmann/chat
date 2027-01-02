// Back and forward through jumps (F12, a reference picked, a symbol from
// ⌘ K), as lsp.rs's `back`/`forward`: each jump notes where it left from;
// going back notes where it is, to come forward to. The shell says where
// the view is and how to show a spot (`setNavigationHost`), and runs
// `goBack`/`goForward` from its `go_back`/`go_forward` commands.
import { Store, useStore, type Path } from "../ipc";

/** A place to return to: a file and, in it, a 0-based line. */
export interface Spot {
  path: Path;
  line: number | null;
  /** Where in the line, in UTF-16, when known: the landed-on symbol. */
  character?: number;
  /** A tab that isn't a file's (a diff, the chat), as the host knows it; `path` then only names it. */
  tab?: unknown;
}

export interface NavigationHost {
  /** Where the view is now: the file showing and its cursor's line, or the tab when it isn't a file's. */
  here(): Spot | null;
  /** Show `spot`: open the file's tab and put the cursor on the line, or its own tab. */
  show(spot: Spot): void;
}

interface Stacks {
  back: Spot[];
  forward: Spot[];
  /** Where the last jump landed: "here" while the view stays on its file. */
  at: Spot | null;
}

export const navigation = new Store<Stacks>({ back: [], forward: [], at: null });
export const useNavigation = () => useStore(navigation);

let host: NavigationHost | null = null;

/** The shell's side of navigation; returns the unset. */
export function setNavigationHost(next: NavigationHost): () => void {
  host = next;
  return () => {
    if (host === next) host = null;
  };
}

const same = (a: Spot | null | undefined, b: Spot | null | undefined) => !!a && !!b && a.path === b.path && a.line === b.line;

function here(): Spot | null {
  const now = host?.here() ?? null;
  const { at } = navigation.get();
  // Still on the file a jump landed on: that's where we are, to the line.
  if (at && now && at.path === now.path && now.line == null) return at;
  return now;
}

/** Go to `to`, remembering `from` (where the view is, by default) to come back to. */
export function jump(to: Spot, from: Spot | null = here()) {
  // From a diff or another page, that's what to come back to, not the file behind it (lsp.rs's `here`).
  const now = host?.here();
  if (now?.tab !== undefined) from = now;
  const { back } = navigation.get();
  const stacked = from && !same(back[back.length - 1], from) ? [...back, from] : back;
  navigation.set({ back: stacked, forward: [], at: to });
  host?.show(to);
}

export function goBack(): boolean {
  const { back, forward } = navigation.get();
  const to = back[back.length - 1];
  if (!to) return false;
  const now = here();
  navigation.set({ back: back.slice(0, -1), forward: now ? [...forward, now] : forward, at: to });
  host?.show(to);
  return true;
}

export function goForward(): boolean {
  const { back, forward } = navigation.get();
  const to = forward[forward.length - 1];
  if (!to) return false;
  const now = here();
  navigation.set({ forward: forward.slice(0, -1), back: now ? [...back, now] : back, at: to });
  host?.show(to);
  return true;
}

export const canGoBack = () => navigation.get().back.length > 0;
export const canGoForward = () => navigation.get().forward.length > 0;
