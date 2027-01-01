/*
 * The git views on their own, at #git: the side panel's Changes page beside
 * the tab it opens. In the app it reads `?folder=` (this repository, say)
 * through the real backend; in a plain browser it runs on a made-up
 * repository behind mocked commands, so it can be looked at and screenshot.
 */
import { useState } from "react";
import { Overlays } from "../ui";
import "./git.css";
import { ChangesPage, RepoPicker } from "./changes-page";
import { CommitDiffTab, CommitsTab } from "./commits-tab";
import { GitDiffTab } from "./git-diff-tab";
import { GitOutputTab } from "./git-output-tab";
import type { GitTab } from "./types";
import { Icon } from "../ui";

const params = new URLSearchParams(location.search);
if (params.get("theme")) document.documentElement.dataset.theme = params.get("theme")!;
const mocked = !("__TAURI_INTERNALS__" in window) || params.has("mock");
const FOLDER = mocked ? "/work/chat" : (params.get("folder") ?? "");
/** Settled once the mocks, if any, are in. */
export const ready = mocked ? import("./demo-mock").then((m) => m.install(FOLDER)) : Promise.resolve();

export function GitDemo() {
  // `?tab=` picks the tab to start on, for screenshots.
  const first: Record<string, GitTab> = {
    commits: { kind: "commits", root: FOLDER },
    commit: { kind: "commits", root: FOLDER, sha: "00029f3c2a71be0d4e5f8a6b7c9d1e2f3a4b5c6d" },
    conflict: { kind: "git_diff", path: `${FOLDER}/Cargo.toml`, staged: false },
    image: { kind: "git_diff", path: `${FOLDER}/assets/icon.png`, staged: false },
    output: { kind: "git_output", root: FOLDER },
  };
  const [tab, setTab] = useState<GitTab | null>(first[params.get("tab") ?? ""] ?? (mocked ? { kind: "git_diff", path: `${FOLDER}/src/git/store.ts`, staged: false } : null));
  const host = { onOpen: setTab, onShowChanges: () => {} };
  const openFile = (path: string) => console.log("open file", path);
  const scope = { folders: [FOLDER], thread: null };
  return (
    <div className="git-demo">
      <aside className="git-demo-side">
        <div className="git-demo-heading">
          <Icon name="branch" className="git-muted" />
          <span className="git-demo-title">Changes</span>
          <RepoPicker {...scope} />
        </div>
        <ChangesPage {...scope} {...host} active={tab} onOpenFile={openFile} />
      </aside>
      <main className="git-demo-tab">
        {tab?.kind === "git_diff" && <GitDiffTab key={tab.path + tab.staged} {...tab} {...host} onOpenFile={openFile} onFollow={(staged) => setTab({ ...tab, staged })} />}
        {tab?.kind === "commits" && <CommitsTab {...tab} {...host} onOpenFile={openFile} />}
        {tab?.kind === "commit_diff" && <CommitDiffTab {...tab} {...host} onOpenFile={openFile} />}
        {tab?.kind === "git_output" && <GitOutputTab root={tab.root} />}
      </main>
      <Overlays />
      <style>{`
        #root { height: 100vh; }
        .git-demo { display: flex; height: 100%; background: var(--chrome); }
        .git-demo-side { width: var(--inspector-width); flex-shrink: 0; display: flex; flex-direction: column; min-height: 0; padding-bottom: 6px; }
        .git-demo-heading { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 8px 0 16px; flex-shrink: 0; }
        .git-demo-title { flex: 1; font-weight: 600; }
        .git-demo-tab { flex: 1; min-width: 0; display: flex; margin: 6px 6px 6px 0; border-radius: 10px; overflow: hidden; border: 1px solid var(--border); background: var(--background); }
      `}</style>
    </div>
  );
}
