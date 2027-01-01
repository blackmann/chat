// The side panel's Context page (side.rs's context_page): the folders the
// project spans and their branches, the agent's plan, the subagents it
// started, the files it read and changed, the instruction files agents
// load, and, at the foot, how full the context window is.
import { useEffect, useState } from "react";
import { ipc, isBusy, type Block, type Path, type ThreadMeta, type ToolCall } from "../ipc";
import { BranchChip, Button, CountBadge, FileIcon, Icon, Line, ScrollArea, Spinner, splitPath, Stat, Tooltip, useContextMenu } from "../ui";
import { useCurrent, useGit } from "./current";
import { home } from "./env";
import { linkEntries, openWithItem } from "./menus";
import { relative, tilde } from "./tabs";
import { openTab, view } from "./workspace";
import { Prototypes, ThreadServers } from "../browser";

/** Files listed before the rest are summed up as "N more". */
const SHOWN = 12;

/** "84.2k" for token counts. */
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** "$0.42 spent", or the amount and code for anything but dollars. */
const money = (amount: number, currency: string) => (["USD", "usd", "$"].includes(currency) ? `$${amount.toFixed(2)} spent` : `${amount.toFixed(2)} ${currency} spent`);

/** Top-level tool calls, in order. */
const toolsOf = (blocks: Block[]) => blocks.flatMap((b) => (typeof b === "object" && "Tool" in b ? [b.Tool] : []));
const working = (t: ToolCall) => t.status === "Running" || t.status === "Pending";

export function ContextPage() {
  const { project, thread, roots, view: shown } = useCurrent();
  const [planFolded, setPlanFolded] = useState(false);
  const [filesFolded, setFilesFolded] = useState(false);
  const [instructions, setInstructions] = useState<[Path, string][]>([]);
  const snapshots = useGit(roots);

  // Instruction files are looked for once per project.
  useEffect(() => {
    setInstructions([]);
    if (project) ipc.instructionFiles(project.id).then(setInstructions).catch(() => {});
  }, [project?.id]);

  const meta = thread?.meta;
  const blocks = thread?.blocks ?? [];
  const subagents = toolsOf(blocks)
    .filter((t) => t.subagent)
    .reverse();
  const busy = subagents.filter(working).length;
  const shownTab = view()?.tabs.find((t) => t.id === view()?.active)?.kind;

  return (
    <div className="context-page">
      <ScrollArea className="side-scroll">
        <div className="context-sections">
          {project?.path && (
            <div className="context-folders">
              {roots.map((root, i) => (
                <div key={root} className="side-row folder-row">
                  <Icon name="folder" size={14} className="muted" />
                  <Line text={tilde(root, home)} className="grow" />
                  {snapshots[i]?.branch && <BranchChip name={snapshots[i]!.branch} className="folder-branch" />}
                  {i > 0 && (
                    <span className="folder-remove">
                      <Button variant="ghost" size="xs" icon="x" tooltip="Remove from project" onClick={() => ipc.removeFolder(project.id, root).catch(() => {})} />
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {meta && meta.plan.length > 0 && (
            <>
              <div className="side-section clickable" role="button" onClick={() => setPlanFolded(!planFolded)}>
                <span>Plan</span>
                <span className="plan-count">
                  {meta.plan.filter(([s]) => s === "Done").length} / {meta.plan.length}
                </span>
                <Icon name={planFolded ? "chevron-right" : "chevron-down"} size={11} />
              </div>
              {!planFolded &&
                meta.plan.map(([step, text], i) => (
                  <div key={i} className="plan-row" data-done={step === "Done" || undefined}>
                    {step === "Done" ? (
                      <Icon name="circle-check" size={14} className="green" />
                    ) : step === "Doing" && isBusy(meta.state) ? (
                      <Spinner size={11} />
                    ) : (
                      <Icon name="circle-dashed" size={14} className="quiet" />
                    )}
                    <Line text={text} className="grow" />
                  </div>
                ))}
            </>
          )}
          {subagents.length > 0 && (
            <>
              <div className="side-section">
                <span>{busy ? `Subagents · ${busy} working` : "Subagents"}</span>
                <CountBadge count={subagents.length} />
              </div>
              {subagents.slice(0, SHOWN).map((tool) => (
                <div
                  key={tool.id}
                  className="side-row clickable"
                  data-on={(shownTab?.kind === "subagent" && shownTab.id === tool.id) || undefined}
                  role="button"
                  onClick={() => openTab({ kind: "subagent", id: tool.id })}
                >
                  <SubagentMark tool={tool} />
                  <Line text={tool.title.trim() || "Subagent"} className="grow" />
                  <span className="side-note">{tool.subagent?.kind ?? ""}</span>
                </div>
              ))}
              {subagents.length > SHOWN && <div className="side-more">{subagents.length - SHOWN} more</div>}
            </>
          )}
          <ThreadServers thread={shown?.thread ?? null} project={project?.id ?? null} />
          <Prototypes project={project?.id ?? null} />
          {meta && meta.files.length > 0 && (
            <>
              <div className="side-section clickable" role="button" onClick={() => setFilesFolded(!filesFolded)}>
                <span>Files</span>
                <CountBadge count={meta.files.length} />
                <Icon name={filesFolded ? "chevron-right" : "chevron-down"} size={11} />
              </div>
              {!filesFolded && meta.files.slice(0, SHOWN).map(([path, touch]) => <TouchedFile key={path} path={path} touch={touch} meta={meta} roots={roots} inRepo={snapshots.some((s) => s && path.startsWith(s.root + "/"))} />)}
              {!filesFolded && meta.files.length > SHOWN && <div className="side-more">{meta.files.length - SHOWN} more</div>}
            </>
          )}
          {instructions.length > 0 && (
            <>
              <div className="side-section">
                <span>Instructions</span>
                <CountBadge count={instructions.length} />
              </div>
              {instructions.map(([path, scope]) => {
                const shown = project?.path && path.startsWith(project.path + "/") ? path.slice(project.path.length + 1) : tilde(path, home);
                const [name, dir] = splitPath(shown);
                return (
                  <div key={path} className="side-row clickable" role="button" onClick={() => openTab({ kind: "file", path })}>
                    <Icon name="file-text" size={14} className="muted" />
                    <Line text={name} detail={dir} detailColor="var(--quiet)" className="grow" />
                    <span className="side-note">{scope}</span>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </ScrollArea>
      {meta && <ContextMeter meta={meta} blocks={blocks} />}
    </div>
  );
}

function SubagentMark({ tool }: { tool: ToolCall }) {
  if (working(tool)) return <Spinner size={11} />;
  return <Icon name="subagent" size={14} className={tool.status === "Failed" ? "red" : "blue"} />;
}

function TouchedFile({ path, touch, meta, roots, inRepo }: { path: Path; touch: string; meta: ThreadMeta; roots: Path[]; inRepo: boolean }) {
  const change = meta.changes.find((c) => c.path === path);
  const [name, dir] = splitPath(relative(path, roots, home));
  const menu = useContextMenu(() =>
    touch === "read"
      ? null
      : [{ label: "View file", icon: "file-code", onSelect: () => openTab({ kind: "file", path }) }, openWithItem(path, false), ...linkEntries(path, inRepo)],
  );
  const note =
    touch === "read" ? (
      <span className="side-note">read</span>
    ) : touch === "created" ? (
      <span className="side-note green">new</span>
    ) : change ? (
      <Stat adds={change.adds} dels={change.dels} />
    ) : (
      <span className="side-note amber">edited</span>
    );
  return (
    <>
      <div
        className="side-row clickable"
        role="button"
        onClick={() => openTab(touch === "read" ? { kind: "file", path } : { kind: "diff", path })}
        onContextMenu={menu.onContextMenu}
      >
        <span className={touch === "read" ? "muted" : "amber"}>
          <FileIcon path={path} size={14} />
        </span>
        <Line text={name} detail={dir} detailColor="var(--quiet)" className="grow" />
        {note}
      </div>
      {menu.menu}
    </>
  );
}

/** What the context holds, by kind: system prompt and tools, tool results, the
 *  person's prompts and the agent's replies. The agent reports only the total,
 *  so the last three are guessed from the transcript since the agent last took
 *  over (about four characters a token), and the system prompt gets the rest. */
export function contextSplit(blocks: Block[], used: number): [number, number, number, number] {
  let start = 0;
  blocks.forEach((b, i) => {
    if (typeof b === "object" && "Handoff" in b) start = i + 1;
  });
  const chars = [0, 0, 0];
  for (const b of blocks.slice(start)) {
    if (typeof b !== "object") continue;
    if ("Tool" in b) {
      chars[0] += b.Tool.output.length;
      chars[2] += b.Tool.title.length + b.Tool.diffs.reduce((n, d) => n + d.new.length, 0);
    } else if ("User" in b) chars[1] += b.User.text.length;
    else if ("Text" in b) chars[2] += b.Text.length;
  }
  const guess = chars.map((c) => Math.floor(c / 4));
  const known = guess.reduce((a, b) => a + b, 0);
  const room = known <= used ? known : used - Math.floor(used / 10);
  const fit = guess.map((g) => (known === 0 ? 0 : Math.floor((g * room) / known)));
  const rest = used - fit.reduce((a, b) => a + b, 0);
  return [rest, fit[0], fit[1], fit[2]];
}

function ContextMeter({ meta, blocks }: { meta: ThreadMeta; blocks: Block[] }) {
  if (!meta.usage || meta.usage[1] <= 0) return null;
  const [used, size] = meta.usage;
  const share = Math.min(1, used / size);
  // Past this the agent is close to compacting, and the figures warm.
  const hot = share > 0.85;
  const split = contextSplit(blocks, used);
  const kinds: [string, string, number][] = [
    ["System & tools", "var(--pink)", split[0]],
    ["Tool results", "var(--amber)", split[1]],
    ["Your prompts", "var(--blue)", split[2]],
    ["Replies", "var(--green)", split[3]],
    ["Free", "var(--hover)", Math.max(0, size - used)],
  ];
  return (
    <div className="context-meter">
      <div className="meter-head">
        <span className="meter-used">{tokens(used)}</span>
        <span className="side-note">of {tokens(size)} tokens</span>
        <span className="grow" />
        <span className="side-note" data-hot={hot || undefined}>
          {Math.round(share * 100)}%
        </span>
      </div>
      <div className="meter-bar">
        {kinds.map(([name, color, n], i) =>
          n > 0 ? (
            <Tooltip key={name} content={`${name} · ${tokens(n)} tokens${i < 4 ? " (estimated)" : ""}`}>
              <div className="meter-piece" style={{ flexGrow: n, background: color }} />
            </Tooltip>
          ) : null,
        )}
      </div>
      <div className="meter-key">
        {kinds.slice(0, 4).map(([name, color, n]) => (
          <div key={name} className="meter-key-item">
            <span className="meter-swatch" style={{ background: color }} />
            <span className="meter-key-name">{name}</span>
            <span className="meter-key-count">{tokens(n)}</span>
          </div>
        ))}
      </div>
      <div className="meter-foot">
        <span data-hot={hot || undefined}>{hot ? "Compacts soon" : `${tokens(Math.max(0, size - used))} left`}</span>
        <span className="grow" />
        {meta.cost && <span>{money(meta.cost[0], meta.cost[1])}</span>}
      </div>
    </div>
  );
}
