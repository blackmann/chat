// One Back and Forward: the language servers' line-level jumps (src/lsp)
// first, then the shell's own places (project, thread, tab).
import { canGoBack, canGoForward, goBack as lspBack, goForward as lspForward, setNavigationHost, useNavigation } from "../lsp";
import { revealInFile } from "./file-tab";
import type { TabKind } from "./tabs";
import * as ws from "./workspace";

/** Each file's cursor line (1-based), as its editor last said. */
export const cursorLines = new Map<string, number>();

export function startNavigation(): () => void {
  return setNavigationHost({
    here: () => {
      const tab = ws.activeTab();
      if (!tab) return null;
      // Any tab is a place to come back to (a Git diff a jump left from, the chat).
      if (tab.kind.kind !== "file") return { path: JSON.stringify(tab.kind), line: null, tab: tab.kind };
      const line = cursorLines.get(tab.kind.path);
      return { path: tab.kind.path, line: line != null ? line - 1 : null };
    },
    show: (spot) => {
      if (spot.tab !== undefined) return void ws.openTab(spot.tab as TabKind);
      ws.openTab({ kind: "file", path: spot.path });
      if (spot.line != null) revealInFile(spot.path, [spot.line + 1, spot.line + 1]);
    },
  });
}

export async function goBack() {
  if (!lspBack()) await ws.goBack();
}
export async function goForward() {
  if (!lspForward()) await ws.goForward();
}

/** Whether Back and Forward have anywhere to go. */
export function useCanNavigate(): [boolean, boolean] {
  useNavigation();
  const s = ws.useWorkspace();
  return [canGoBack() || s.back.length > 0, canGoForward() || s.forward.length > 0];
}
