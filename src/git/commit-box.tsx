import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { ipc, useSettings, type Path } from "../ipc";
import { Icon, Tooltip, confirm, type IconName, type MenuEntry } from "../ui";
import { BarButton } from "./changes-page";
import { Dropdown } from "./dropdown";
import * as git from "./ipc";
import { amends, asFailure, confettiAnchor, failed, isBusy, messages, run, useRunning, writingStore, type GitHost } from "./store";
import { canPull, canPush, conflict, conflicts, isStaged, plural, pushed, stateName, type Operation, type Snapshot } from "./types";

/** The commit box's least height, as settings.rs's COMMIT_BOX_MIN. */
const MIN = 96;

/**
 * The commit message and what acts on it. The field grows with its text (2
 * to 5 rows) until the box is given a height by dragging its top edge; then
 * it fills that height and scrolls. Double-clicking the edge lets it grow again.
 */
export function CommitBox({ snapshot, folder, host }: { snapshot: Snapshot; folder: Path; host: GitHost }) {
  const settings = useSettings();
  const saved = settings?.commit_box_height ?? null;
  // While dragged, the height follows the pointer; it's saved once the drag ends.
  const [dragging, setDragging] = useState<number | null>(null);
  const height = dragging ?? saved;
  const message = messages.use(folder);
  const amend = amends.use(folder);
  const writing = writingStore.use(folder);
  const running = useRunning(folder);
  const busy = running !== null;
  const field = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);

  // Grow with the text, 2 to 5 rows, while the box has no height of its own.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el || height !== null) return;
    const line = parseFloat(getComputedStyle(el).lineHeight) || 18;
    el.style.height = "auto";
    el.style.height = `${Math.min(5 * line, Math.max(2 * line, el.scrollHeight))}px`;
  }, [message, height]);

  const staged = snapshot.entries.filter(isStaged).length;
  const hasMessage = message.trim().length > 0;
  const conflicted = snapshot.entries.some(conflict);
  // A pushed commit is left alone, as with undo: amending it would need a force push.
  const canAmend = !!snapshot.last_commit && !pushed(snapshot);
  const amending = amend.on && canAmend;
  // A merge whose conflicts are settled is committed even if it changed nothing.
  const merging = snapshot.state === "merge";
  // A rebase, cherry-pick or revert carries on from the same button once settled.
  const carryOn = snapshot.state && snapshot.state !== "merge" ? snapshot.state : null;
  const canCommit = !busy && !conflicted && (carryOn !== null || (hasMessage && (staged > 0 || amending || merging)));
  const dropped = snapshot.last_commit?.files.filter((f) => amend.drop.includes(f.path)).length ?? 0;
  const commitTip = conflicted
    ? "Resolve conflicts before committing"
    : carryOn
      ? `Continue the ${stateName(carryOn)}`
      : amending && !hasMessage
        ? "Enter a commit message"
        : amending
          ? staged && dropped
            ? `Add ${staged} staged file${plural(staged)} and take ${dropped} out of the last commit`
            : staged
              ? `Add ${staged} staged file${plural(staged)} to the last commit`
              : dropped
                ? `Take ${dropped} file${plural(dropped)} out of the last commit`
                : "Reword the last commit"
          : merging && hasMessage
            ? "Commit the merge"
            : staged === 0
              ? "Nothing staged. Tick the files to commit"
              : !hasMessage
                ? "Enter a commit message"
                : `Commit ${staged} staged file${plural(staged)}`;

  const commit = () => {
    if (!canCommit) return;
    if (carryOn) return run(folder, { kind: "continue", value: carryOn }, host);
    if (amending) {
      // Only files still in the commit can be taken out of it.
      const drop = (snapshot.last_commit?.files ?? []).map((f) => f.path).filter((p) => amend.drop.includes(p));
      return run(folder, { kind: "amend", value: { message, drop } }, host);
    }
    run(folder, { kind: "commit", value: message }, host);
  };

  const write = async () => {
    // Asking again while it writes stops it; the backend answers the first ask with nothing.
    writingStore.set(folder, !writing);
    try {
      const written = await git.writeMessage(folder);
      if (written !== null) messages.set(folder, written);
    } catch (error) {
      failed(folder, asFailure(error, "Writing a commit message"), host);
    } finally {
      if (!writing) writingStore.set(folder, false);
    }
  };
  const canWrite = writing || (!busy && !conflicted && snapshot.entries.length > 0);

  // The box's bottom stays put, so its height is the distance from the pointer down to it.
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.detail > 1) return;
    event.preventDefault();
    const bottom = box.current!.getBoundingClientRect().bottom;
    const max = Math.max(MIN, innerHeight * 0.7);
    const at = (y: number) => Math.round(Math.min(max, Math.max(MIN, bottom - y)));
    let last = height ?? box.current!.offsetHeight;
    const move = (e: globalThis.PointerEvent) => setDragging((last = at(e.clientY)));
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      if (last !== saved) ipc.updateSettings({ commit_box_height: last }).finally(() => setDragging(null));
      else setDragging(null);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  return (
    <div ref={box} className="commit-box" data-fixed={height !== null || undefined} style={height !== null ? { height } : undefined}>
      <div
        className="commit-box-edge"
        onPointerDown={drag}
        onDoubleClick={() => ipc.updateSettings({ commit_box_height: null })}
        role="separator"
        aria-orientation="horizontal"
        aria-label="Commit box height"
      />
      <textarea
        ref={field}
        className="commit-field"
        placeholder="Commit message…"
        rows={2}
        spellCheck={false}
        value={message}
        onChange={(e) => messages.set(folder, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            commit();
          }
        }}
      />
      <div className="commit-actions">
        {amending ? (
          <BarButton icon="check" disabled={!canCommit} tooltip={commitTip} onClick={commit}>
            {running === "commit" ? "Amending…" : "Amend"}
          </BarButton>
        ) : (
          <SyncButton snapshot={snapshot} folder={folder} host={host} />
        )}
        <div className="commit-staged">{staged > 0 && `${staged} file${plural(staged)} staged`}</div>
        {amending ? (
          <BarButton
            disabled={busy}
            tooltip="Stop amending"
            onClick={() => {
              amends.set(folder, { on: false, drop: [] });
              // The last commit's message goes again if it wasn't touched.
              if (messages.get(folder) === snapshot.last_commit?.message) messages.set(folder, "");
            }}
          >
            Cancel
          </BarButton>
        ) : (
          <div className="git-split">
            <Tooltip content={writing ? "Writing a commit message… Click to stop" : staged > 0 ? "Write a commit message for the staged changes" : "Write a commit message for all changes"}>
              <button type="button" className="git-split-part git-write" data-writing={writing || undefined} disabled={!canWrite} onClick={write} aria-label="Write commit message">
                <Icon name="message-sparkle" size={14} />
              </button>
            </Tooltip>
            <span className="git-split-rule" />
            <Tooltip content={commitTip}>
              <button type="button" className="git-split-part git-commit" disabled={!canCommit} onClick={commit}>
                {carryOn ? (running === "other" ? "Continuing…" : "Continue") : running === "commit" ? "Committing…" : "Commit"}
              </button>
            </Tooltip>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The push button, which turns to what the branch needs: Pull when the
 * upstream has commits it lacks, Sync when each has some the other lacks,
 * else Push. The arrow beside it offers each step on its own.
 */
function SyncButton({ snapshot, folder, host }: { snapshot: Snapshot; folder: Path; host: GitHost }) {
  const running = useRunning(folder);
  // A merge or rebase under way is settled before anything else moves.
  const settled = snapshot.state === null && conflicts(snapshot) === 0;
  const free = running === null && settled;
  const { ahead, behind } = snapshot;
  const upstream = snapshot.upstream ?? "";
  let icon: IconName, text: string, count: string | null, tip: string, op: Operation, enabled: boolean;
  if (canPull(snapshot) && ahead > 0) {
    [icon, text, count, op, enabled] = ["chevrons-up-down", "Sync", `${behind}↓ ${ahead}↑`, { kind: "sync" }, free];
    tip = `Pull ${behind} commit${plural(behind)} from ${upstream}, then push ${ahead}`;
  } else if (canPull(snapshot)) {
    [icon, text, count, op, enabled] = ["arrow-down", "Pull", String(behind), { kind: "pull", value: { rebase: false } }, free];
    tip = `Pull ${behind} commit${plural(behind)} from ${upstream}`;
  } else {
    tip = !snapshot.last_commit
      ? "Nothing to push yet"
      : snapshot.upstream === null
        ? "Push this branch and track it on the remote"
        : ahead === 0
          ? `Up to date with ${upstream}`
          : `Push ${ahead} commit${plural(ahead)} to ${upstream}`;
    [icon, text, count, op, enabled] = ["arrow-up", "Push", snapshot.upstream !== null && ahead > 0 ? String(ahead) : null, { kind: "push" }, free && canPush(snapshot)];
  }
  const doing = { push: "Pushing…", pull: "Pulling…", sync: "Syncing…", fetch: "Fetching…" }[running as string];
  if (doing) [text, count] = [doing, null];
  if (!settled) tip = "Settle what is under way first";

  const tracked = snapshot.upstream !== null;
  const menu = (): MenuEntry[] => {
    const free = !isBusy(folder) && settled;
    const item = (label: string, icon: IconName, n: number, enabled: boolean, op: Operation): MenuEntry => ({
      label,
      icon,
      detail: n > 0 ? String(n) : undefined,
      disabled: !enabled,
      onSelect: () => run(folder, op, host),
    });
    const out: MenuEntry[] = [
      item("Fetch", "rotate-ccw", 0, free, { kind: "fetch" }),
      "separator",
      item("Pull", "arrow-down", behind, free && tracked, { kind: "pull", value: { rebase: false } }),
      item("Pull (rebase)", "arrow-down", behind, free && tracked, { kind: "pull", value: { rebase: true } }),
      item("Push", "arrow-up", ahead, free && canPush(snapshot), { kind: "push" }),
      "separator",
      item("Sync", "chevrons-up-down", 0, free && tracked, { kind: "sync" }),
    ];
    const state = snapshot.state;
    if (state) {
      out.push("separator", {
        label: `Abort ${stateName(state)}`,
        icon: "circle-x",
        disabled: isBusy(folder),
        onSelect: async () => {
          const ok = await confirm({
            title: `Abort the ${stateName(state)}?`,
            detail: "Everything goes back to how it was before it started, conflicts settled so far included.",
            action: "Abort",
            danger: true,
          });
          if (ok) run(folder, { kind: "abort", value: state }, host);
        },
      });
    }
    return out;
  };

  return (
    <div className="git-split">
      <Tooltip content={tip}>
        <button
          ref={(el) => {
            confettiAnchor.current = el;
          }}
          type="button"
          className="git-split-part git-sync"
          disabled={!enabled}
          onClick={() => run(folder, op, host)}
        >
          <Icon name={icon} size={13} />
          {text}
          {count && <span className="git-sync-count">{count}</span>}
        </button>
      </Tooltip>
      <span className="git-split-rule" />
      <Dropdown className="git-split-part git-sync-more" entries={menu} width={180} side="above" align="start" tooltip="Fetch, pull, push or sync">
        <Icon name="chevron-down" size={11} />
      </Dropdown>
    </div>
  );
}
