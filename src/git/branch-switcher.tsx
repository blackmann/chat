import type { Path } from "../ipc";
import { BranchChip, Icon, type MenuEntry } from "../ui";
import { Dropdown } from "./dropdown";
import { run, useRunning, type GitHost } from "./store";
import { validBranchName, type Snapshot } from "./types";

/**
 * The branch checked out, which opens a list to switch to another: a local
 * one, a remote one (checked out as a new local branch tracking it), or a
 * new one named from the search text.
 */
export function BranchSwitcher({ snapshot, folder, host }: { snapshot: Snapshot; folder: Path; host: GitHost }) {
  const running = useRunning(folder);
  const act = (op: Parameters<typeof run>[1]) => () => run(folder, op, host);
  const entries = (): MenuEntry[] => {
    // A branch checked out in another worktree can't be checked out here too.
    const elsewhere = new Set(snapshot.worktrees.filter((w) => w.path !== snapshot.root && w.branch).map((w) => w.branch!));
    const local = snapshot.local_branches;
    const out: MenuEntry[] = [
      {
        query: (typed) => {
          const name = typed.trim();
          const item = { label: `Create branch "${name}"`, icon: "plus" as const };
          if (local.includes(name)) return { ...item, description: "A branch with this name already exists", disabled: true };
          if (!validBranchName(name)) return { ...item, description: "Not a valid branch name", disabled: true };
          return { ...item, description: "From the current commit, keeping your changes", onSelect: act({ kind: "create_branch", value: name }) };
        },
      },
    ];
    if (local.length) {
      out.push({ section: "Local" });
      for (const b of local) {
        const current = b === snapshot.branch;
        if (elsewhere.has(b)) out.push({ label: b, icon: "branch", checked: current, detail: "other worktree", disabled: true });
        else out.push({ label: b, icon: "branch", checked: current, onSelect: current ? undefined : act({ kind: "switch", value: b }) });
      }
    }
    // Remote branches with a local one of the same name are reached through it.
    const remote = snapshot.remote_branches.filter((r) => {
      const at = r.indexOf("/");
      return at < 0 || !local.includes(r.slice(at + 1));
    });
    if (remote.length) {
      out.push({ section: "Remote" });
      for (const r of remote) out.push({ label: r, icon: "branch", onSelect: act({ kind: "switch_remote", value: r }) });
    }
    return out;
  };
  return (
    <Dropdown className="git-branch" entries={entries} search="Switch to or create a branch…" width={300} tooltip="Switch branch" disabled={running !== null}>
      <BranchChip name={running === "branch" ? "Switching…" : snapshot.branch} />
      <Icon name="chevron-down" size={11} className="git-branch-chevron" />
    </Dropdown>
  );
}
