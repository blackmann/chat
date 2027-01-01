/*
 * The commit graph (history.rs), after Gitflow's: every branch's history
 * beside its lanes, and below it a commit's message, the files it changed
 * and their diffs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useSettings, type Path } from "../ipc";
import { ago } from "../editor";
import { PaneHeader } from "../editor";
import { Button, Divider, EmptyState, Icon, Resizer, ScrollArea, SearchInput, Spinner, Stat, Tooltip, splitPath, type MenuEntry } from "../ui";
import { Dropdown } from "./dropdown";
import { DiffBody, ImageLayout } from "./git-diff-tab";
import { GraphCell, graphWidth } from "./graph";
import * as git from "./ipc";
import { asFailure, commitToShow, copyText, failed, useSnapshotFor, type GitHost } from "./store";
import { plural, short, type CommitDetail, type Diff, type LogCommit, type LogRead, type RefKind } from "./types";
import { VirtualList, type VirtualListHandle } from "./virtual-list";

const ROW = 28;
const GRAPH_MAX = 260;
const GRAPH_MIN = 58;
const LOG_LIMIT = 3000;

/** The GitHub account a commit address belongs to: `123+login@` or `login@` at `users.noreply.github.com`. */
export function githubLogin(email: string): string | null {
  const suffix = "@users.noreply.github.com";
  if (!email.endsWith(suffix)) return null;
  const local = email.slice(0, -suffix.length);
  const login = local.includes("+") ? local.slice(local.indexOf("+") + 1) : local;
  return login && /^[A-Za-z0-9-]+$/.test(login) ? login : null;
}

/** Up to two letters for a name: its first and last words' first letters. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  const first = (w: string) => [...w][0]?.toUpperCase() ?? "";
  if (!words.length) return "?";
  if (words.length === 1) return first(words[0]);
  return first(words[0]) + first(words[words.length - 1]);
}

const nameHash = (name: string) => [...new TextEncoder().encode(name)].reduce((h, b) => (Math.imul(h, 33) ^ b) >>> 0, 5381);

/** Whether a commit answers a search: by subject, author, ref, or a hash's start. */
export function matches(c: LogCommit, query: string): boolean {
  return (
    c.subject.toLowerCase().includes(query) ||
    c.author.toLowerCase().includes(query) ||
    c.email.toLowerCase().includes(query) ||
    c.sha.startsWith(query) ||
    c.refs.some((r) => r.name.toLowerCase().includes(query))
  );
}

const date = (time: number) => new Date(time * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const since = (time: number) => ago(Math.max(0, Date.now() / 1000 - time));

const REF_COLORS: Record<RefKind, [string, string]> = {
  head: ["var(--green)", "var(--green-tint)"],
  branch: ["var(--blue)", "var(--blue-tint)"],
  remote: ["var(--muted)", "var(--hover)"],
  tag: ["var(--amber)", "var(--amber-tint)"],
};

/** Pictures that failed to load, so they aren't asked for again this session. */
const noAvatar = new Set<string>();

/** An author's picture (GitHub's, for its private addresses), or their initials on their colour. */
export function Avatar({ name, email, size = 16 }: { name: string; email: string; size?: number }) {
  const login = githubLogin(email);
  const [broken, setBroken] = useState(!login || noAvatar.has(login));
  if (login && !broken)
    return (
      <img
        className="avatar"
        src={`https://avatars.githubusercontent.com/${login}?s=64`}
        width={size}
        height={size}
        alt=""
        draggable={false}
        onError={() => {
          noAvatar.add(login);
          setBroken(true);
        }}
      />
    );
  const hue = `var(--lane-${nameHash(name) % 8})`;
  return (
    <span
      className="avatar avatar-initials"
      style={{ width: size, height: size, color: hue, background: `color-mix(in srgb, ${hue} 18%, transparent)`, fontSize: Math.max(8, size * 0.42) }}
    >
      {initials(name)}
    </span>
  );
}

/** A hash that copies itself on a click. */
function ShaChip({ sha }: { sha: string }) {
  return (
    <Tooltip content="Copy full hash">
      <button type="button" className="sha-chip" onClick={() => copyText(sha)}>
        {short(sha)}
      </button>
    </Tooltip>
  );
}

const STATUS: Record<string, [string, string]> = {
  A: ["A", "var(--green)"],
  D: ["D", "var(--red)"],
  R: ["R", "var(--blue)"],
  C: ["C", "var(--blue)"],
  T: ["T", "var(--amber)"],
};
const StatusMark = ({ status }: { status: string }) => {
  const [letter, color] = STATUS[status] ?? ["M", "var(--amber)"];
  return (
    <span className="status-mark" style={{ color }}>
      {letter}
    </span>
  );
};

type Result<T> = { ok: T } | { error: string };

export interface CommitsTabProps extends GitHost {
  /** The repository's root. */
  root: Path;
  /** A commit to show, as when a blame note's hash leads here. */
  sha?: string;
  onOpenFile: (path: Path) => void;
}

// What each repository's graph tab had picked, kept while the app runs.
const kept = new Map<Path, { branch: string | null; split: number; files: number }>();

export function CommitsTab({ root, sha, onOpenFile, ...host }: CommitsTabProps) {
  const memory = kept.get(root) ?? { branch: null, split: 420, files: 260 };
  const [log, setLog] = useState<Result<LogRead> | null>(null);
  const [branch, setBranch] = useState<string | null>(memory.branch);
  const [reading, setReading] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [selected, setSelected] = useState<string | null>(sha ?? null);
  const [query, setQuery] = useState("");
  const [split, setSplit] = useState(memory.split);
  const [filesWidth, setFilesWidth] = useState(memory.files);
  const [forced, setForced] = useState(0);
  const list = useRef<VirtualListHandle>(null);
  const reveal = useRef(!!sha);
  // Refs move as Git does: the repository's snapshot changing is the cue to look.
  const snapshot = useSnapshotFor(root);
  const tips = useRef<string | null>(null);

  useEffect(() => {
    kept.set(root, { branch, split, files: filesWidth });
  }, [root, branch, split, filesWidth]);
  // A commit asked for by a link (a blame note's hash, a commit diff's), now or while open.
  const asked = commitToShow.use(root);
  const wanted = asked ?? sha ?? null;
  useEffect(() => {
    if (!wanted) return;
    setSelected(wanted);
    reveal.current = true;
    if (asked) commitToShow.set(root, null);
  }, [wanted]);

  useEffect(() => {
    let live = true;
    setReading(true);
    git
      .log(root, branch, forced ? null : tips.current)
      .then((read) => {
        if (!live || !read) return;
        tips.current = read.tips;
        setLog({ ok: read });
      })
      .catch((e) => live && setLog({ error: String(e) }))
      .finally(() => live && setReading(false));
    return () => {
      live = false;
    };
  }, [root, branch, snapshot, forced]);

  const commits = log && "ok" in log ? log.ok.commits : [];
  const index = useMemo(() => new Map(commits.map((c, i) => [c.sha, i])), [commits]);
  const q = query.trim().toLowerCase();

  // Scroll the selected commit into view once it's listed, when asked to.
  useEffect(() => {
    if (!reveal.current || !selected) return;
    const i = index.get(selected);
    if (i !== undefined) {
      list.current?.center(i);
      reveal.current = false;
    }
  }, [index, selected]);

  const select = (next: string | null, scroll = false) => {
    reveal.current = scroll;
    setSelected(next);
  };

  /** Enter in the search: the next commit it matches below the selected one, or above with shift, wrapping around. */
  const nextMatch = (back: boolean) => {
    const n = commits.length;
    if (!q || !n) return;
    const from = selected ? index.get(selected) : undefined;
    const order = Array.from({ length: n }, (_, k) => (from === undefined ? (back ? n - 1 - k : k) : back ? (from + n - 1 - k) % n : (from + 1 + k) % n));
    const found = order.find((i) => matches(commits[i], q));
    if (found !== undefined) select(commits[found].sha, true);
  };

  const fetch = async () => {
    setFetching(true);
    try {
      await git.operate(root, { kind: "fetch" });
    } catch (e) {
      failed(root, asFailure(e, "Fetch"), host);
    } finally {
      setFetching(false);
      setForced((n) => n + 1);
    }
  };

  const count = log && "ok" in log ? (q ? `${commits.filter((c) => matches(c, q)).length} matching` : `${commits.length}${commits.length >= LOG_LIMIT ? "+" : ""} commit${plural(commits.length)}`) : null;

  const branches = log && "ok" in log ? log.ok.branches : [];
  const branchEntries = (): MenuEntry[] => [
    { label: "All branches", icon: "graph", checked: branch === null, onSelect: () => pick(null) },
    ...(branches.length ? (["separator", { section: "Branches" }] as MenuEntry[]) : []),
    ...branches.map((b): MenuEntry => ({ label: b, icon: "branch", checked: branch === b, onSelect: () => pick(b) })),
  ];
  const pick = (b: string | null) => {
    if (b === branch) return;
    reveal.current = selected !== null;
    tips.current = null;
    setBranch(b);
  };

  let body;
  if (!log) body = <div className="git-loading">Reading history…</div>;
  else if ("error" in log) body = <EmptyState icon="graph" title="Couldn't read history" detail={log.error} />;
  else if (!commits.length) body = <EmptyState icon="commit" title="No commits" detail="This repository has no history yet." />;
  else body = <History read={log.ok} selected={selected} query={q} listRef={list} onSelect={(s) => select(s === selected ? null : s)} />;

  return (
    <div className="commits-tab">
      <div className="commits-head">
        <Dropdown className="commits-branch" entries={branchEntries} search="Find a branch…" width={300}>
          <Icon name={branch ? "branch" : "graph"} size={13} className="git-muted" />
          <span className="commits-branch-name">{branch ?? "All branches"}</span>
          <Icon name="chevron-down" size={12} className="git-muted" />
        </Dropdown>
        <Divider />
        <div className="commits-search">
          <SearchInput
            plain
            value={query}
            onChange={setQuery}
            placeholder="Search commits"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                nextMatch(e.shiftKey);
              }
            }}
          />
        </div>
        {count && <span className="git-label">{count}</span>}
        <div className="git-grow" />
        {reading && <Spinner />}
        <Button variant="outline" size="xs" icon="arrow-down" loading={fetching} tooltip="git fetch --all --prune --tags" onClick={fetch}>
          Fetch
        </Button>
        <Button
          variant="ghost"
          size="xs"
          icon="rotate-ccw"
          tooltip="Read history again"
          onClick={() => {
            tips.current = null;
            setForced((n) => n + 1);
          }}
        />
      </div>
      <div className="commits-body">
        {selected ? (
          <>
            <div className="commits-top">{body}</div>
            <div className="commits-detail" style={{ height: split }}>
              <Resizer label="Resize commit detail" edge="top" size={split} min={160} max={1600} onResize={setSplit} />
              <Detail root={root} sha={selected} listed={index.has(selected) ? commits[index.get(selected)!] : null} filesWidth={filesWidth} onFilesWidth={setFilesWidth} onSelect={(s) => select(s, true)} onClose={() => select(null)} onOpenFile={onOpenFile} host={host} />
            </div>
          </>
        ) : (
          body
        )}
      </div>
    </div>
  );
}

function History({ read, selected, query, listRef, onSelect }: { read: LogRead; selected: string | null; query: string; listRef: React.Ref<VirtualListHandle>; onSelect: (sha: string) => void }) {
  const width = Math.min(GRAPH_MAX, Math.max(GRAPH_MIN, graphWidth(read.graph.lanes)));
  const row = (i: number) => {
    const c = read.commits[i];
    const picked = c.sha === selected;
    const dim = !!query && !matches(c, query);
    const head = c.refs.some((r) => r.kind === "head");
    return (
      <div key={c.sha} className="commit-row" data-selected={picked || undefined} data-dim={dim || undefined} onClick={() => onSelect(c.sha)}>
        <div className="commit-graph" style={{ width }}>
          <GraphCell row={read.graph.rows[i]} width={width} height={ROW} head={head} fill={picked ? "var(--selected)" : "var(--background)"} />
        </div>
        <div className="commit-description">
          {c.refs.slice(0, 4).map((r) => {
            const [fg, bg] = REF_COLORS[r.kind];
            return (
              <span key={r.kind + r.name} className="ref-chip" style={{ color: fg, background: bg }}>
                {r.kind === "tag" && <Icon name="tag" size={10} />}
                {r.kind === "head" && <Icon name="check" size={10} />}
                <span className="ref-chip-name">{r.name}</span>
              </span>
            );
          })}
          <span className="commit-subject">{c.subject}</span>
        </div>
        <div className="commit-author">
          <Avatar name={c.author} email={c.email} />
          <span className="commit-author-name">{c.author}</span>
        </div>
        <div className="commit-sha">{short(c.sha)}</div>
        <div className="commit-date">{since(c.time)}</div>
      </div>
    );
  };
  return (
    <div className="commits-list">
      <div className="commits-columns">
        <div style={{ width }} className="commits-col-graph">
          Graph
        </div>
        <div className="commits-col-description">Description</div>
        <div className="commits-col-author">Author</div>
        <div className="commits-col-sha">Commit</div>
        <div className="commits-col-date">Date</div>
      </div>
      <VirtualList ref={listRef} count={read.commits.length} rowHeight={ROW} row={row} className="commits-rows" />
    </div>
  );
}

function Detail({
  root,
  sha,
  listed,
  filesWidth,
  onFilesWidth,
  onSelect,
  onClose,
  onOpenFile,
  host,
}: {
  root: Path;
  sha: string;
  listed: LogCommit | null;
  filesWidth: number;
  onFilesWidth: (w: number) => void;
  onSelect: (sha: string) => void;
  onClose: () => void;
  onOpenFile: (path: Path) => void;
  host: GitHost;
}) {
  const [detail, setDetail] = useState<Result<CommitDetail> | null>(null);
  const [file, setFile] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setDetail(null);
    setFile(null);
    git
      .commitDetail(root, sha)
      .then((d) => {
        if (!live) return;
        setDetail({ ok: d });
        setFile(d.files[0]?.path ?? null);
      })
      .catch((e) => live && setDetail({ error: String(e) }));
    return () => {
      live = false;
    };
  }, [root, sha]);

  const info = detail && "ok" in detail ? detail.ok : null;
  const title = info ? (info.message.split("\n")[0] ?? "") : (listed?.subject ?? "");
  const rest = info ? info.message.slice(info.message.indexOf("\n") + 1).trim() : "";
  const body = info && info.message.includes("\n") ? rest : "";
  const who = info ?? listed;
  const parents = info?.parents ?? listed?.parents ?? [];

  let lower;
  if (!detail) lower = <div className="git-loading">Loading changes…</div>;
  else if ("error" in detail) lower = <EmptyState icon="commit" title="Couldn't read this commit" detail={detail.error} />;
  else if (!detail.ok.files.length) lower = <EmptyState icon="file-diff" title="No changes" detail="This commit changed no files against its first parent." />;
  else {
    const d = detail.ok;
    const [adds, dels] = d.files.reduce<[number, number]>((t, f) => (f.stat ? [t[0] + f.stat[0], t[1] + f.stat[1]] : t), [0, 0]);
    lower = (
      <div className="commit-split">
        <div className="commit-files" style={{ width: filesWidth }}>
          <div className="commit-files-head">
            {d.files.length} file{plural(d.files.length)}
            <div className="git-grow" />
            <Stat adds={adds} dels={dels} />
          </div>
          <ScrollArea className="commit-files-list" page="var(--background)">
            {d.files.map((f) => {
              const [name, dir] = splitPath(f.path);
              return (
                <Tooltip key={f.path} content={f.old_path ? `${f.old_path} → ${f.path}` : f.path}>
                  <div className="commit-file" data-selected={file === f.path || undefined} onClick={() => setFile(f.path)}>
                    <StatusMark status={f.status} />
                    <span className="commit-file-name">
                      <span className="commit-file-base">{name}</span>
                      {dir && <span className="commit-file-dir">{dir}</span>}
                    </span>
                    {f.stat && <Stat adds={f.stat[0]} dels={f.stat[1]} />}
                  </div>
                </Tooltip>
              );
            })}
          </ScrollArea>
          <Resizer label="Resize files" edge="right" size={filesWidth} min={160} max={500} onResize={onFilesWidth} />
        </div>
        <div className="commit-file-diff">
          {file ? (
            <CommitFileDiff root={root} detail={d} path={file} onOpenFile={onOpenFile} host={host} />
          ) : (
            <EmptyState icon="file-diff" title="No file picked" detail="Pick a file to see its change." />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="commit-detail">
      <div className="commit-detail-head">
        <div className="commit-detail-title">
          <Icon name="commit" size={14} className="git-muted" />
          <span className="commit-detail-subject">{title}</span>
          <ShaChip sha={sha} />
          <Button variant="ghost" size="xs" icon="x" tooltip="Close" onClick={onClose} />
        </div>
        {who && (
          <div className="commit-detail-who">
            <Avatar name={who.author} email={who.email} />
            <span className="commit-detail-author">{who.author}</span>
            <span>
              committed {since(who.time)} · {date(who.time)}
            </span>
            {parents.length > 0 && (
              <>
                <span className="git-quiet">·</span>
                <span>{parents.length > 1 ? "parents" : "parent"}</span>
              </>
            )}
            {parents.map((p) => (
              <Tooltip key={p} content="Go to this parent">
                <button type="button" className="commit-parent" onClick={() => onSelect(p)}>
                  {short(p)}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        {body && <div className="commit-message">{body}</div>}
      </div>
      <div className="commit-detail-body">{lower}</div>
    </div>
  );
}

/** A commit's change to one file, read once per commit and file. */
function useCommitDiff(root: Path, detail: CommitDetail | null, path: string) {
  const [diff, setDiff] = useState<Result<Diff> | null>(null);
  useEffect(() => {
    const file = detail?.files.find((f) => f.path === path);
    if (!detail || !file) return;
    let live = true;
    setDiff(null);
    git
      .commitDiff(root, detail.sha, detail.parents[0] ?? null, file)
      .then((d) => live && setDiff({ ok: d }))
      .catch((e) => live && setDiff({ error: String(e) }));
    return () => {
      live = false;
    };
  }, [root, detail?.sha, path]);
  return diff;
}

const asBody = (diff: Result<Diff> | null) => diff && ("ok" in diff && diff.ok.kind === "conflict" ? { ok: { kind: "binary" } as Diff } : diff);

function CommitFileDiff({ root, detail, path, onOpenFile, host }: { root: Path; detail: CommitDetail; path: string; onOpenFile: (p: Path) => void; host: GitHost }) {
  const diff = useCommitDiff(root, detail, path);
  const stacked = useSettings()?.image_diff_stacked ?? false;
  const file = detail.files.find((f) => f.path === path);
  return (
    <div className="git-tab">
      <PaneHeader icon="file-diff" path={path}>
        {file?.stat && <Stat adds={file.stat[0]} dels={file.stat[1]} />}
        {diff && "ok" in diff && diff.ok.kind === "image" && <ImageLayout />}
        <Button variant="ghost" size="xs" tooltip="Open this change in its own tab" onClick={() => host.onOpen({ kind: "commit_diff", root, sha: detail.sha, path })}>
          Open diff
        </Button>
        {file?.status !== "D" && (
          <Button variant="ghost" size="xs" onClick={() => onOpenFile(`${root}/${path}`)}>
            Open file
          </Button>
        )}
      </PaneHeader>
      <div className="git-tab-body">
        <DiffBody path={path} diff={asBody(diff)} stacked={stacked} file={file?.status === "D" ? null : `${root}/${path}`} source={`${root}/${path}`} />
      </div>
    </div>
  );
}

export interface CommitDiffTabProps extends GitHost {
  root: Path;
  sha: string;
  /** Relative to `root`. */
  path: string;
  onOpenFile: (path: Path) => void;
}

/** The tab a commit's change to one file opens in. */
export function CommitDiffTab({ root, sha, path, onOpenFile, ...host }: CommitDiffTabProps) {
  const [detail, setDetail] = useState<CommitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    git.commitDetail(root, sha).then(setDetail, (e) => setError(String(e)));
  }, [root, sha]);
  const diff = useCommitDiff(root, detail, path);
  const stacked = useSettings()?.image_diff_stacked ?? false;
  const file = detail?.files.find((f) => f.path === path);
  return (
    <div className="git-tab">
      <div className="git-tab-head">
        <Tooltip content="Show in the commit graph">
          <button type="button" className="commit-parent" onClick={() => host.onOpen({ kind: "commits", root, sha })}>
            {short(sha)}
          </button>
        </Tooltip>
        <span className="git-tab-title commit-diff-subject">{detail?.message.split("\n")[0] ?? ""}</span>
        {file?.stat && <Stat adds={file.stat[0]} dels={file.stat[1]} />}
        <div className="git-grow" />
        {diff && "ok" in diff && diff.ok.kind === "image" && <ImageLayout />}
        {file && file.status !== "D" && (
          <Button variant="ghost" size="xs" onClick={() => onOpenFile(`${root}/${path}`)}>
            Open file
          </Button>
        )}
      </div>
      <div className="git-tab-body">{error ? <EmptyState icon="commit" title="Couldn't read this commit" detail={error} /> : <DiffBody path={path} diff={asBody(diff)} stacked={stacked} file={file?.status === "D" ? null : `${root}/${path}`} source={`${root}/${path}`} />}</div>
    </div>
  );
}
