/*
 * The Changes page (git_panel.rs), after Zed's Git panel: changed files under
 * Conflicts, Staged and Unstaged (a file staged in part is under both), each
 * with a checkbox that moves it across, its line counts on that side and its
 * status letter; stashes; and the commit box with the sync and commit buttons.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Draft, Path } from "../ipc";
import { Button, Checkbox, CountBadge, EmptyState, Icon, Line, ScrollArea, Stat, Tooltip, confirm, splitPath, useContextMenu, type MenuEntries, type MenuEntry } from "../ui";
import { composerBus } from "../chat/bus";
import { BranchSwitcher } from "./branch-switcher";
import { CommitBox } from "./commit-box";
import { Dropdown } from "./dropdown";
import * as git from "./ipc";
import { sameDir, useGitPlace, type GitScope } from "./place";
import { TRASH, amends, copyText, initRepo, isBusy, messages, run, useRead, useReads, useRunning, type GitHost } from "./store";
import {
  canStage,
  conflict,
  discardTrashes,
  isStaged,
  isUnstaged,
  paths,
  plural,
  sameTab,
  stagePaths,
  stat,
  stateName,
  status,
  submoduleSummary,
  type Entry,
  type GitTab,
  type Operation,
  type Snapshot,
} from "./types";

/** Rows a section draws; an unignored build folder can put tens of thousands of files in one. */
const MAX_ROWS = 300;

export interface ChangesPageProps extends GitScope, GitHost {
  /** The tab on show, so its row reads as selected. */
  active?: GitTab | null;
  onOpenFile: (path: Path) => void;
  /** Put a request in the composer (resolve these conflicts), for the user to send; the thread's composer by default. */
  onAskAgent?: (draft: Draft) => void;
  /** Entries for a changed file's right-click menu, above Discard; a default set otherwise. */
  fileMenu?: (path: Path) => MenuEntry[];
}

type Section = "conflicts" | "staged" | "unstaged";
const SECTIONS: Section[] = ["conflicts", "staged", "unstaged"];
const TITLES: Record<Section, string> = { conflicts: "Conflicts", staged: "Staged", unstaged: "Unstaged" };
const holds = (section: Section, e: Entry) => (section === "conflicts" ? conflict(e) : section === "staged" ? isStaged(e) : isUnstaged(e) && !conflict(e));
const sum = (stats: ([number, number] | null)[]) => stats.reduce<[number, number]>((t, s) => (s ? [t[0] + s[0], t[1] + s[1]] : t), [0, 0]);

/** A file's status letter in its change's colour. */
export const statusColor = (letter: string) =>
  letter === "A" || letter === "?" ? "var(--green)" : letter === "D" || letter === "U" ? "var(--red)" : letter === "R" || letter === "C" ? "var(--blue)" : "var(--amber)";

/** What a checkbox does: unstage what is under Staged, stage what is under Unstaged. */
function toggle(entries: Entry[], staged: boolean): Operation {
  const all = [...new Set(entries.flatMap((e) => (staged ? paths(e) : stagePaths(e))))];
  return staged ? { kind: "unstage", value: all } : { kind: "stage", value: all };
}

export function ChangesPage(props: ChangesPageProps) {
  const place = useGitPlace(props);
  const { folder, tree } = place;
  const read = useRead(tree);
  const running = useRunning(tree);
  const busy = running !== null;

  if (!folder || !tree) return <EmptyState icon="branch" title="No project" detail="Open a project to see Git changes." />;
  if (!read) return <div className="git-loading">Loading Git changes…</div>;
  if (!read.snapshot) {
    const error = read.error ?? "";
    return (
      <EmptyState icon="branch" title="Git unavailable" detail={error}>
        {error.includes("not a git repository") && (
          <BarButton disabled={busy} onClick={() => initRepo(tree, props)}>
            {running === "init" ? "Initializing…" : "Initialize Repository"}
          </BarButton>
        )}
      </EmptyState>
    );
  }
  return <Changes {...props} snapshot={read.snapshot} folder={folder} tree={tree} showRepo={place.showRepo} showTree={place.showTree} />;
}

interface ChangesProps extends ChangesPageProps {
  snapshot: Snapshot;
  folder: Path;
  tree: Path;
  showRepo: (path: Path) => void;
  showTree: (folder: Path, tree: Path) => void;
}

function Changes(props: ChangesProps) {
  const { snapshot, tree } = props;
  const running = useRunning(tree);
  const busy = running !== null;
  const [discardArmed, setDiscardArmed] = useState<boolean | null>(null);
  const [dropArmed, setDropArmed] = useState<number | null>(null);
  // A row menu's Discard, armed by its first pick; the page redraws the open menu.
  const menuArmed = useRef(false);
  const [, rerender] = useState(0);
  // Arming lasts until something else happens.
  useEffect(() => {
    setDiscardArmed(null);
    setDropArmed(null);
  }, [snapshot, running]);

  // Now and then, unasked, learn of commits on the remote; the backend keeps it to every few minutes.
  const tracked = snapshot.upstream !== null;
  useEffect(() => {
    if (!tracked) return;
    const look = () => document.hasFocus() && !isBusy(tree) && git.fetchQuietly(tree).catch(() => {});
    look();
    const timer = window.setInterval(look, 60_000);
    return () => window.clearInterval(timer);
  }, [tree, tracked]);

  const op = (operation: Operation) => run(tree, operation, props);
  const entries = snapshot.entries;
  const [adds, dels] = sum(entries.flatMap((e) => [e.staged_stat, e.unstaged_stat]));
  const sections = SECTIONS.map((s) => [s, entries.filter((e) => holds(s, e))] as const);
  const conflicted = sections[0][1].length > 0;
  const anyStaged = sections[1][1].length > 0;

  const discard = async (list: Entry[], staged: boolean) => {
    const trashed = list.filter((e) => discardTrashes(e, staged));
    if (trashed.length) {
      const one = trashed.length === 1 ? (trashed[0].path.split("/").pop() ?? trashed[0].path) : null;
      const others = list.length - trashed.length;
      const detail =
        others > 0
          ? `Git has no copy of them. You can get them back from the ${TRASH}. Changes to ${others} other file${plural(others)} are discarded too.`
          : trashed.length === 1
            ? `Git has no copy of this file. You can get it back from the ${TRASH}.`
            : `Git has no copy of these files. You can get them back from the ${TRASH}.`;
      const ok = await confirm({ title: one ? `Move “${one}” to the ${TRASH}?` : `Move ${trashed.length} files to the ${TRASH}?`, detail, action: `Move to ${TRASH}`, danger: true });
      if (!ok) return;
    }
    op({ kind: "discard", value: { entries: list, staged } });
  };

  // Without a handler of the shell's, the request goes straight into the thread's composer.
  const thread = props.thread ?? null;
  const ask = props.onAskAgent ?? (thread !== null ? (draft: Draft) => toComposer(thread, draft) : null);
  const askAgent = () => {
    const files = entries.filter(conflict);
    if (!files.length || !ask) return;
    const doing = snapshot.state ? `a ${stateName(snapshot.state)}` : "applying changes";
    const MOST = 12;
    let text = `Git stopped on conflicts during ${doing}. Resolve the conflict markers in `;
    const chips = files.slice(0, MOST).map((e, i) => {
      text += (i > 0 ? " " : "") + "\uFFFC";
      const name = e.path.split("/").pop() ?? e.path;
      return { label: name, sent: `@${e.path}`, reference: e.path, icon: "file", image: null };
    });
    if (files.length > MOST) text += ` and the ${files.length - MOST} other conflicted files \`git status\` lists`;
    text += ". Keep what both sides meant where they can live together, and tell me where you had to choose. Don't stage, commit or continue: I'll review first.";
    ask({ text, chips });
  };

  const rowMenu = useContextMenu(
    (event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("[data-git-row]");
      if (!target) return null;
      const [section, index] = target.dataset.gitRow!.split(":");
      const list = sections.find(([s]) => s === section)?.[1] ?? [];
      const entry = list[Number(index)];
      if (!entry) return null;
      const path = `${snapshot.root}/${entry.path}`;
      if (section === "conflicts") return conflictMenu(path, entry);
      return changeMenu(path, entry, section === "staged");
    },
    { width: 270 },
  );

  const settle = (entry: Entry, side: "current" | "incoming" | null) =>
    op(side ? { kind: "take_side", value: { paths: [entry.path], side } } : { kind: "stage", value: [entry.path] });

  const conflictMenu = (path: Path, entry: Entry): MenuEntry[] => [
    { label: "Open conflict", icon: "file-diff", description: "Pick a side for each conflict", onSelect: () => props.onOpen({ kind: "git_diff", path, staged: false }) },
    "separator",
    { label: "Keep current", icon: "arrow-up", description: "The whole file as it was checked out", disabled: busy, onSelect: () => settle(entry, "current") },
    { label: "Take incoming", icon: "arrow-down", description: "The whole file as it was being brought in", disabled: busy, onSelect: () => settle(entry, "incoming") },
    { label: "Mark as resolved", icon: "check", description: "Stage the file as it stands now", disabled: busy, onSelect: () => settle(entry, null) },
    "separator",
    { label: "Ask agent to resolve", icon: "sparkle", disabled: !ask, onSelect: askAgent },
    { label: "View file", icon: "file-code", disabled: entry.worktree === "D" || entry.index === "D", onSelect: () => props.onOpenFile(path) },
  ];

  const changeMenu = (path: Path, entry: Entry, staged: boolean): MenuEntries => {
    const gone = status(entry, staged) === "D";
    const top: MenuEntry[] = props.fileMenu?.(path) ?? [
      { label: "View file", icon: "file-code", disabled: gone, onSelect: () => props.onOpenFile(path) },
      ...(gone
        ? []
        : ([
            { label: "Copy link", icon: "link", onSelect: () => git.remoteLink(path, null, false).then(copyText).catch(() => {}) },
            { label: "Copy permalink", icon: "link", onSelect: () => git.remoteLink(path, null, true).then(copyText).catch(() => {}) },
          ] as MenuEntry[])),
    ];
    // Files bound for the Trash are confirmed with an alert; others take a second pick, the menu staying open.
    menuArmed.current = false;
    const trashes = discardTrashes(entry, staged);
    return () => [
      ...top,
      "separator",
      {
        label: menuArmed.current ? "Click again to discard" : "Discard changes",
        icon: "undo",
        disabled: busy,
        keepOpen: !menuArmed.current && !trashes,
        onSelect: () => {
          if (menuArmed.current || trashes) discard([entry], staged);
          else {
            menuArmed.current = true;
            rerender((n) => n + 1);
          }
        },
      },
    ];
  };

  const open = props.active?.kind === "git_diff" ? props.active : null;

  return (
    <div className="git-page">
      <div className="git-summary">
        <BranchSwitcher snapshot={snapshot} folder={tree} host={props} />
        {snapshot.worktrees.length > 1 && <WorktreePicker {...props} />}
      </div>
      <ScrollArea className="git-list" onContextMenu={rowMenu.onContextMenu}>
        <AmendSection snapshot={snapshot} tree={tree} busy={busy} />
        {sections.map(([section, list]) => {
          if (!list.length) return null;
          const staged = section === "staged";
          const conflicts = section === "conflicts";
          const canToggle = !busy && !conflicts;
          const [a, d] = sum(list.map((e) => stat(e, staged)));
          const armed = discardArmed === staged;
          return (
            <div key={section} className="git-section">
              <div className="git-section-head">
                {conflicts ? (
                  <span className="git-tick-space" />
                ) : (
                  <Tick on={staged} enabled={canToggle} tip={staged ? "Unstage all" : "Stage all"} onToggle={() => op(toggle(list, staged))} />
                )}
                <span className="git-section-title" data-conflicts={conflicts || undefined}>
                  {TITLES[section]}
                </span>
                <CountBadge count={list.length} />
                <div className="git-grow" />
                {!conflicts && <Stat adds={a} dels={d} />}
                {!conflicts && (
                  <Button
                    variant={armed ? "danger" : "ghost"}
                    size="xs"
                    icon={armed ? undefined : "undo"}
                    disabled={busy}
                    tooltip={
                      armed
                        ? `Click again to discard. Files Git never kept go to the ${TRASH}`
                        : staged
                          ? "Discard all changes to these files, staged and unstaged"
                          : "Discard all unstaged changes"
                    }
                    onClick={() => {
                      // Files bound for the Trash get an alert, which is confirmation enough.
                      if (list.some((e) => discardTrashes(e, staged)) || armed) {
                        setDiscardArmed(null);
                        discard(list, staged);
                      } else setDiscardArmed(staged);
                    }}
                  >
                    {armed ? "Discard?" : undefined}
                  </Button>
                )}
                {conflicts && <Button variant="ghost" size="xs" icon="bot" tooltip="Ask agent to resolve" disabled={!ask} onClick={askAgent} />}
              </div>
              {list.slice(0, MAX_ROWS).map((entry, i) => {
                const path = `${snapshot.root}/${entry.path}`;
                const letter = status(entry, staged);
                const [name, dir] = splitPath(entry.path);
                const selected = !!open && sameTab(open, { kind: "git_diff", path, staged });
                // A submodule stages as a pointer to its checked-out commit, and
                // opens as a repository of its own when it's checked out.
                const sub = entry.submodule;
                const opens = !!sub && snapshot.submodules.includes(path);
                const toggles = canToggle && (staged || canStage(entry));
                const tip = sub ? (staged ? "Unstage the submodule's new commit" : "Stage the submodule's new commit") : staged ? "Unstage" : "Stage";
                const counts = stat(entry, staged);
                let trailing: ReactNode = null;
                if (conflicts) trailing = null;
                else if (sub) {
                  const summary = submoduleSummary(sub);
                  trailing = <span className="git-note">{staged || canStage(entry) ? summary : `${summary} · commit inside to stage`}</span>;
                } else if (counts) trailing = <Stat adds={counts[0]} dels={counts[1]} />;
                else if (letter !== "D") trailing = <span className="git-note">binary</span>;
                return (
                  <div
                    key={entry.path}
                    className="git-row"
                    data-git-row={`${section}:${i}`}
                    data-selected={selected || undefined}
                    data-gone={letter === "D" || undefined}
                    data-submodule={sub ? entry.path : undefined}
                    onClick={() => (opens ? props.showRepo(path) : props.onOpen({ kind: "git_diff", path, staged }))}
                  >
                    {conflicts ? <span className="git-tick-space" /> : <Tick on={staged} enabled={toggles} tip={tip} onToggle={() => op(toggle([entry], staged))} />}
                    <Line text={name} detail={dir || undefined} detailColor="var(--quiet)" className="git-row-name" />
                    {trailing}
                    <span className="git-letter" style={{ color: statusColor(letter) }}>
                      {letter === "?" ? "U" : letter}
                    </span>
                  </div>
                );
              })}
              {list.length > MAX_ROWS && (
                <div className="git-more">
                  {list.length - MAX_ROWS} more file{plural(list.length - MAX_ROWS)} not shown
                </div>
              )}
            </div>
          );
        })}
        <Stashes snapshot={snapshot} busy={busy} armed={dropArmed} onArm={setDropArmed} op={op} />
      </ScrollArea>
      {rowMenu.menu}
      <DetachedWarning snapshot={snapshot} busy={busy} op={op} />
      {entries.length > 0 && (
        <div className="git-totals">
          <span className="git-totals-files">
            {entries.length} file{plural(entries.length)} changed{anyStaged && `, ${sections[1][1].length} staged`}
          </span>
          <Stat adds={adds} dels={dels} />
          <div className="git-grow" />
          <StashButton enabled={!conflicted && !busy} staged={anyStaged} onStash={(staged_only) => op({ kind: "stash", value: { staged_only } })} />
        </div>
      )}
      <CommitBox snapshot={snapshot} folder={tree} host={props} />
      <LastCommit snapshot={snapshot} tree={tree} busy={busy} running={running} host={props} />
    </div>
  );
}

/** A draft's text and chips, typed into the thread's composer at its caret, which then takes the keys. */
function toComposer(thread: number, draft: Draft) {
  const parts = draft.text.split("\uFFFC");
  parts.forEach((part, i) => {
    // A chip brings its own space after it.
    if (i > 0) part = part.replace(/^ /, "");
    if (part) composerBus.type(thread, part);
    if (i < draft.chips.length) composerBus.insertChip(thread, draft.chips[i]);
  });
  composerBus.focus(thread);
}

/** A checkbox: on under Staged, off under Unstaged. The row behind opens the diff; the box only stages. */
export function Tick({ on, enabled, tip, onToggle }: { on: boolean; enabled: boolean; tip?: string; onToggle: () => void }) {
  return (
    <Tooltip content={tip} disabled={!tip || !enabled}>
      <span className="git-tick" onClick={(e) => e.stopPropagation()}>
        <Checkbox checked={on} disabled={!enabled} onChange={onToggle} aria-label={tip} />
      </span>
    </Tooltip>
  );
}

/** A raised, bordered button, as in a native toolbar. */
export function BarButton({ children, icon, disabled, tooltip, onClick, className = "" }: { children: ReactNode; icon?: "check"; disabled?: boolean; tooltip?: string; onClick?: () => void; className?: string }) {
  return (
    <Tooltip content={tooltip} disabled={!tooltip}>
      <button type="button" className={`git-bar-button ${className}`} disabled={disabled} onClick={onClick}>
        {icon && <Icon name={icon} size={13} />}
        {children}
      </button>
    </Tooltip>
  );
}

// ── The summary row's pickers ───────────────────────────────────────────────

/** Which checkout of the folder's repository to show. The thread's agent moves this when it reports working in another worktree. */
function WorktreePicker(props: ChangesProps) {
  const { snapshot, folder } = props;
  const reported = props.worktrees?.[folder] ?? null;
  const main = !snapshot.worktrees.length || sameDir(snapshot.worktrees[0].path, snapshot.root);
  const name = main ? "main" : folderName(snapshot.root);
  const following = !!reported && sameDir(reported, snapshot.root);
  const entries = (): MenuEntry[] => [
    { section: "Worktrees" },
    ...snapshot.worktrees.map((tree, i): MenuEntry => {
      const theirs = (reported && sameDir(reported, tree.path)) || (i === 0 && !reported);
      const branch = tree.branch ?? "detached";
      // The main checkout is the folder itself, keyed as the project knows it.
      const target = i === 0 ? folder : tree.path;
      return {
        label: i === 0 ? "main" : folderName(tree.path),
        icon: "worktree",
        detail: theirs && reported ? `${branch} · this thread` : branch,
        keepDetailEnd: true,
        checked: sameDir(tree.path, snapshot.root),
        onSelect: () => props.showTree(folder, target),
      };
    }),
  ];
  return (
    <Dropdown className="git-picker git-worktree" entries={entries} width={300} align="end">
      <Icon name="worktree" size={13} className={main ? "git-muted" : "git-blue"} />
      <span className="git-picker-name" data-main={main || undefined}>
        {name}
      </span>
      {following && <span className="git-picker-note">· this thread</span>}
      <Icon name="chevron-down" size={11} className="git-quiet" />
    </Dropdown>
  );
}

export const folderName = (path: Path) => path.replace(/\/+$/, "").split("/").pop() || path;

/**
 * With several folders (or submodules), which repository the Changes page
 * shows: for the side panel's heading, beside its title. Nothing with one.
 */
export function RepoPicker(props: GitScope) {
  const place = useGitPlace(props);
  const rows = place.repos.flatMap(({ root, subs }) => [{ path: root, sub: false }, ...subs.map((path) => ({ path, sub: true }))]);
  const trees = useReads(rows.map((r) => place.treeFor(r.path)));
  if (place.repos.length < 2 && place.repos.every((r) => !r.subs.length)) return null;
  const entries = (): MenuEntry[] => [
    { section: "Repository" },
    ...rows.map(({ path, sub }, i): MenuEntry => {
      const s = trees[i]?.snapshot;
      const n = s?.entries.length ?? 0;
      const detail = s ? (n ? `${s.branch} · ${n}` : s.branch) : sub ? "submodule" : undefined;
      return { label: folderName(path), indent: sub ? 1 : 0, icon: sub ? "submodule" : "folder", checked: place.folder === path, detail, keepDetailEnd: !!s, onSelect: () => place.showRepo(path) };
    }),
  ];
  return (
    <Dropdown className="git-picker git-repo" entries={entries} width={280}>
      <Icon name={place.nested ? "submodule" : "folder"} size={13} className="git-muted" />
      <span className="git-picker-name">{place.folder ? folderName(place.folder) : ""}</span>
      <Icon name="chevron-down" size={11} className="git-quiet" />
    </Dropdown>
  );
}

/** Puts changes aside: all of them, untracked files included, or only what is staged. */
function StashButton({ enabled, staged, onStash }: { enabled: boolean; staged: boolean; onStash: (stagedOnly: boolean) => void }) {
  return (
    <Dropdown
      className="git-square"
      disabled={!enabled}
      tooltip={enabled ? "Stash changes" : "Nothing to stash"}
      side="above"
      align="end"
      width={240}
      entries={[
        { section: "Stash" },
        { label: "Stash all changes", icon: "archive", description: "Untracked files included", onSelect: () => onStash(false) },
        { label: "Stash staged changes", icon: "archive", description: "Leaves unstaged and untracked files as they are", disabled: !staged, onSelect: () => onStash(true) },
      ]}
    >
      <Icon name="archive" size={13} />
    </Dropdown>
  );
}

// ── Sections under the changes ──────────────────────────────────────────────

/** While amending, the files the last commit changed, ticked to keep. Unticked ones leave the commit on Amend. */
function AmendSection({ snapshot, tree, busy }: { snapshot: Snapshot; tree: Path; busy: boolean }) {
  const amend = amends.use(tree);
  const last = snapshot.last_commit;
  const pushedAlready = snapshot.upstream !== null && snapshot.ahead === 0;
  if (!amend.on || !last || pushedAlready || !last.files.length) return null;
  const drop = new Set(amend.drop);
  const kept = last.files.filter((f) => !drop.has(f.path));
  const [a, d] = sum(kept.map((f) => f.stat));
  const set = (next: string[]) => amends.set(tree, { on: true, drop: next });
  return (
    <div className="git-section">
      <div className="git-section-head">
        <Tick
          on={kept.length === last.files.length}
          enabled={!busy}
          tip={kept.length === 0 ? "Keep all" : "Take all out"}
          onToggle={() => set(kept.length === 0 ? [] : last.files.map((f) => f.path))}
        />
        <span className="git-section-title">In last commit</span>
        <CountBadge count={kept.length} />
        <div className="git-rule" />
        <Stat adds={a} dels={d} />
      </div>
      {last.files.map((file) => {
        const dropped = drop.has(file.path);
        const [name, dir] = splitPath(file.path);
        return (
          <div key={file.path} className="git-row" data-static data-dropped={dropped || undefined} data-gone={dropped || file.status === "D" || undefined}>
            <Tick
              on={!dropped}
              enabled={!busy}
              tip={dropped ? "Keep in the commit" : "Take out of the commit, keeping its changes"}
              onToggle={() => set(dropped ? amend.drop.filter((p) => p !== file.path) : [...amend.drop, file.path])}
            />
            <Line text={name} detail={dir || undefined} detailColor="var(--quiet)" className="git-row-name" />
            {file.stat && <Stat adds={file.stat[0]} dels={file.stat[1]} />}
            <span className="git-letter" style={{ color: statusColor(file.status) }}>
              {file.status}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Stashed changes, newest first: pop one back, apply it (keeping it), or drop it, which takes a second click. */
function Stashes({ snapshot, busy, armed, onArm, op }: { snapshot: Snapshot; busy: boolean; armed: number | null; onArm: (i: number | null) => void; op: (o: Operation) => void }) {
  if (!snapshot.stashes.length) return null;
  return (
    <div className="git-section">
      <div className="git-section-head">
        <Icon name="archive" size={13} className="git-muted" />
        <span className="git-section-title">Stashes</span>
        <CountBadge count={snapshot.stashes.length} />
        <div className="git-rule" />
      </div>
      {snapshot.stashes.map((stash) => {
        const dropping = armed === stash.index;
        const tip = stash.branch ? `${stash.message} · on ${stash.branch} · ${stash.when}` : `${stash.message} · ${stash.when}`;
        return (
          <Tooltip key={stash.index} content={tip}>
            <div className="git-row git-stash" data-static data-armed={dropping || undefined}>
              <Line text={stash.message || "Stashed changes"} detail={stash.branch ?? undefined} detailColor="var(--quiet)" className="git-row-name" />
              <span className="git-stash-when">{stash.when}</span>
              <div className="git-stash-actions">
                <Button variant="ghost" size="xs" disabled={busy} tooltip="Restore these changes and remove the stash" onClick={() => op({ kind: "stash_pop", value: stash.index })}>
                  Pop
                </Button>
                <Button variant="ghost" size="xs" disabled={busy} tooltip="Restore these changes and keep the stash" onClick={() => op({ kind: "stash_apply", value: stash.index })}>
                  Apply
                </Button>
                <Button
                  variant={dropping ? "danger" : "ghost"}
                  size="xs"
                  icon={dropping ? undefined : "trash"}
                  disabled={busy}
                  tooltip={dropping ? "Click again to delete this stash for good" : "Delete this stash"}
                  onClick={() => (dropping ? op({ kind: "stash_drop", value: stash.index }) : onArm(stash.index))}
                >
                  {dropping ? "Drop?" : undefined}
                </Button>
              </div>
            </div>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Over the commit box when HEAD is detached: offers a branch already at HEAD, which checks out without moving anything. */
function DetachedWarning({ snapshot, busy, op }: { snapshot: Snapshot; busy: boolean; op: (o: Operation) => void }) {
  if (!snapshot.detached || snapshot.state) return null;
  const branch = snapshot.head_branches[0] ?? null;
  const local = !!branch && snapshot.local_branches.includes(branch);
  const name = branch && !local ? branch.slice(branch.indexOf("/") + 1) : branch;
  return (
    <div className="git-detached">
      <Icon name="triangle-alert" size={13} className="git-amber" />
      <span className="git-detached-text">{branch ? "Detached HEAD: commits here won't be on a branch" : "Detached HEAD: switch to a branch above before committing"}</span>
      {branch && (
        <Button
          variant="ghost"
          size="xs"
          disabled={busy}
          tooltip={local ? "Switch to this branch: it's already at this commit" : "Start a local branch tracking this one: it's already at this commit"}
          onClick={() => op(local ? { kind: "switch", value: branch } : { kind: "switch_remote", value: branch })}
        >
          Check out {name}
        </Button>
      )}
    </div>
  );
}

/** The last commit, with ways to open the graph, amend it, or take it back while it is still local. */
function LastCommit({ snapshot, tree, busy, running, host }: { snapshot: Snapshot; tree: Path; busy: boolean; running: string | null; host: GitHost }) {
  const amend = amends.use(tree);
  const last = snapshot.last_commit;
  if (!last) return null;
  const pushedAlready = snapshot.upstream !== null && snapshot.ahead === 0;
  const canAmend = !pushedAlready;
  const amending = amend.on && canAmend;
  return (
    <div className="git-last">
      <Button variant="ghost" size="sm" icon="graph" tooltip="Commit graph" onClick={() => host.onOpen({ kind: "commits", root: snapshot.root })} />
      <Tooltip content={last.message}>
        <div className="git-last-subject">{last.message.split("\n")[0]}</div>
      </Tooltip>
      <Button
        variant="ghost"
        size="sm"
        icon="pencil"
        disabled={busy || !canAmend || amending}
        tooltip={!canAmend ? "Already pushed, so it can't be amended here" : amending ? "Amending: edit the message, then Amend" : "Amend last commit: reword it, or add what is staged"}
        onClick={() => {
          amends.set(tree, { on: true, drop: [] });
          // Its message comes up to edit.
          messages.set(tree, last.message);
        }}
      />
      <Button
        variant="ghost"
        size="sm"
        icon="undo"
        loading={running === "undo"}
        disabled={busy || pushedAlready || amending}
        tooltip={pushedAlready ? "Already pushed, so it can't be undone here" : "Undo last commit, keeping its changes staged"}
        onClick={() => run(tree, { kind: "undo_commit" }, host)}
      />
    </div>
  );
}
