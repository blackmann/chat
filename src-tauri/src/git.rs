//! Git for the Changes page, the commit graph and the diff tabs: each checkout
//! a view shows is watched (counted, as several views can show one) and read
//! again when the file watcher sees something `git status` would, then pushed
//! as `git:{key}` when it changed. Operations, diffs, history and commit
//! messages are commands; a failed one says what Git printed, for the output tab.
use crate::emit::Emit;
use chat_core::git::{self, ChangedFile, CommitDetail, Diff, Entry, LogCommit, Operation, PullRequest, Snapshot, Take};
use chat_core::graph::{self, Graph};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::runtime::Handle;

/// How long a burst of file events settles before one read for all of it.
const SETTLE: Duration = Duration::from_millis(150);
/// Quiet fetches of one repository are at least this far apart.
const FETCH_EVERY: Duration = Duration::from_secs(180);
/// How much of a patch a commit message is written from.
const MESSAGE_PATCH: usize = 60_000;

/// What a watched checkout reads as: its snapshot, or why there is none
/// ("not a git repository" offers `git init`).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GitRead {
    pub folder: PathBuf,
    /// The event it's pushed on is `git:{key}`.
    pub key: String,
    pub snapshot: Option<Snapshot>,
    pub error: Option<String>,
}

impl GitRead {
    fn new(folder: &Path, read: Result<Snapshot, String>) -> Self {
        let (snapshot, error) = match read {
            Ok(s) => (Some(s), None),
            Err(e) => (None, Some(e)),
        };
        Self { folder: folder.to_path_buf(), key: key(folder), snapshot, error }
    }
}

/// The name a folder's pushes go out under: event names can't hold a path's dots and spaces.
pub fn key(folder: &Path) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(folder.to_string_lossy().as_bytes());
    hex::encode(&digest[..8])
}

pub fn event(folder: &Path) -> String {
    format!("git:{}", key(folder))
}

/// A Git command that failed: what it was, what Git printed, and the line
/// worth a toast. `conflicts` is set when it stopped on conflicts instead.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct GitFailure {
    pub what: String,
    pub output: String,
    pub summary: Option<String>,
    pub conflicts: usize,
}

impl GitFailure {
    pub fn new(what: &str, output: String, conflicts: usize) -> Self {
        Self { what: what.to_owned(), summary: summary(&output), output, conflicts }
    }
}

/// Git's own `error:` or `fatal:` line when it gave one, else the first thing it said.
fn summary(output: &str) -> Option<String> {
    let lines = || output.lines().map(str::trim).filter(|l| !l.is_empty());
    let line = lines().find_map(|l| l.strip_prefix("error:").or_else(|| l.strip_prefix("fatal:"))).map(str::trim).or_else(|| lines().next())?;
    Some(line.to_owned())
}

/// What an operation is called when it fails, in a toast and the output tab.
pub fn operation_name(operation: &Operation) -> &'static str {
    match operation {
        Operation::Stage(_) => "Stage",
        Operation::Unstage(_) => "Unstage",
        Operation::Commit(_) => "Commit",
        Operation::Push => "Push",
        Operation::Fetch => "Fetch",
        Operation::Pull { .. } => "Pull",
        Operation::Sync => "Sync",
        Operation::TakeSide { .. } => "Resolve",
        Operation::Abort(_) => "Abort",
        Operation::Continue(_) => "Continue",
        Operation::Amend { .. } => "Amend",
        Operation::UndoCommit => "Undo commit",
        Operation::Discard { .. } => "Discard",
        Operation::Stash { .. } => "Stash",
        Operation::StashPop(_) => "Stash pop",
        Operation::StashApply(_) => "Stash apply",
        Operation::StashDrop(_) => "Stash drop",
        Operation::Switch(_) | Operation::SwitchRemote(_) => "Switch branch",
        Operation::CreateBranch(_) => "Create branch",
    }
}

/// An operation that landed; a push off the main branch offers a pull request.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Done {
    pub pull_request: Option<PullRequest>,
}

/// History as the commit graph shows it, with where the refs pointed when read.
#[derive(Clone, Debug, Serialize)]
pub struct LogRead {
    pub tips: String,
    pub commits: Vec<LogCommit>,
    pub graph: Graph,
    /// Every branch to pick from: local, then remote-tracking.
    pub branches: Vec<String>,
}

/// Run `git` work off the async threads.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f).await.expect("git work not to panic")
}

pub struct Git {
    inner: Arc<Inner>,
}

struct Inner {
    emit: Arc<dyn Emit>,
    state: Mutex<Watched>,
    kick: tokio::sync::Notify,
}

#[derive(Default)]
struct Watched {
    watcher: Option<chat_core::git_watch::Watcher>,
    /// Checkouts some view shows, with how many views show each.
    trees: HashMap<PathBuf, usize>,
    /// What each was last read as, so only changes go out.
    sent: HashMap<PathBuf, GitRead>,
    fetched: HashMap<PathBuf, Instant>,
    /// Commit messages being written, by folder, to stop on a second ask.
    writing: HashMap<PathBuf, tokio::task::AbortHandle>,
    /// How long the last read took: a slow repository is read less often.
    cost: Duration,
}

impl Git {
    pub fn new(emit: Arc<dyn Emit>, rt: &Handle) -> Self {
        let inner = Arc::new(Inner { emit, state: Mutex::new(Watched::default()), kick: tokio::sync::Notify::new() });
        let changes = match chat_core::git_watch::Watcher::new() {
            Ok((watcher, changes)) => {
                inner.lock().watcher = Some(watcher);
                Some(changes)
            }
            Err(_) => None,
        };
        let weak = Arc::downgrade(&inner);
        rt.spawn(async move {
            use futures::StreamExt;
            let mut changes = changes;
            loop {
                // Without a watcher, look every couple of seconds instead.
                let woke = {
                    let Some(inner) = weak.upgrade() else { return };
                    let kicked = inner.kick.notified();
                    tokio::pin!(kicked);
                    match &mut changes {
                        Some(rx) => tokio::select! {
                            got = rx.next() => got.is_some(),
                            _ = &mut kicked => true,
                            _ = tokio::time::sleep(Duration::from_secs(1)) => false,
                        },
                        None => tokio::select! {
                            _ = &mut kicked => true,
                            _ = tokio::time::sleep(Duration::from_secs(2)) => true,
                        },
                    }
                };
                if !woke {
                    continue;
                }
                // A save, checkout or build is a burst: let it settle, and
                // longer for a repository that's slow to read.
                tokio::time::sleep(SETTLE).await;
                let Some(inner) = weak.upgrade() else { return };
                let wait = (inner.lock().cost * 2).min(Duration::from_secs(3));
                if wait > Duration::from_millis(50) {
                    tokio::time::sleep(wait).await;
                }
                if let Some(rx) = &mut changes {
                    while rx.try_recv().is_ok() {}
                }
                inner.rescan().await;
            }
        });
        Self { inner }
    }

    /// Show a checkout: its reading now, and pushes when it changes.
    pub async fn watch(&self, folder: PathBuf) -> GitRead {
        *self.inner.lock().trees.entry(folder.clone()).or_default() += 1;
        let read = self.inner.read(&folder).await;
        self.inner.sync_watcher();
        read
    }

    pub fn unwatch(&self, folder: &Path) {
        let mut state = self.inner.lock();
        match state.trees.get_mut(folder) {
            Some(n) if *n > 1 => *n -= 1,
            Some(_) => {
                state.trees.remove(folder);
                state.sent.remove(folder);
            }
            None => {}
        }
        drop(state);
        self.inner.sync_watcher();
    }

    /// Read every watched checkout again soon, as when the window comes forward.
    pub fn refresh(&self) {
        self.inner.kick.notify_one();
    }

    /// Read every watched checkout now, pushing what changed.
    pub async fn rescan(&self) {
        self.inner.rescan().await;
    }

    /// Run an operation in the checkout at `folder`, then read it again.
    pub async fn operate(&self, folder: PathBuf, operation: Operation) -> Result<Done, GitFailure> {
        let root = self.root_of(&folder);
        let what = operation_name(&operation);
        // These stop partway when both sides changed the same lines: not a failure, but work to do.
        let stops = matches!(operation, Operation::Pull { .. } | Operation::Sync | Operation::Continue(_) | Operation::StashPop(_) | Operation::StashApply(_));
        let pushing = matches!(operation, Operation::Push | Operation::Sync);
        let result = blocking(move || {
            let result = git::operate(&root, operation);
            let conflicts = if stops && result.is_err() { git::conflicted(&root) } else { 0 };
            // Off the main branch, what was pushed can be proposed for it.
            let offer = if pushing && result.is_ok() { git::pull_request(&root) } else { None };
            result.map(|_| offer).map_err(|e| (e, conflicts))
        })
        .await;
        self.inner.rescan().await;
        result.map(|pull_request| Done { pull_request }).map_err(|(output, conflicts)| GitFailure::new(what, output, conflicts))
    }

    /// `git init` a folder that isn't in a repository yet.
    pub async fn init(&self, folder: PathBuf) -> Result<(), GitFailure> {
        let at = folder.clone();
        let result = blocking(move || git::init(&at)).await;
        self.inner.rescan().await;
        result.map_err(|e| GitFailure::new("Init", e, 0))
    }

    /// Fetch the branch's remote unasked, now and then, so the sync button
    /// knows of commits to pull. Says whether it fetched; failures pass quietly.
    pub async fn fetch_quietly(&self, folder: PathBuf) -> bool {
        let root = {
            let mut state = self.inner.lock();
            let Some(read) = state.sent.get(&folder).and_then(|r| r.snapshot.as_ref()) else { return false };
            if read.upstream.is_none() || read.state.is_some() {
                return false;
            }
            let root = read.root.clone();
            if state.fetched.get(&root).is_some_and(|at| at.elapsed() < FETCH_EVERY) {
                return false;
            }
            state.fetched.insert(root.clone(), Instant::now());
            root
        };
        let _ = blocking(move || git::fetch_quietly(&root)).await;
        self.inner.rescan().await;
        true
    }

    /// Have an agent write a Conventional Commits message for what is staged
    /// in `folder` (or every change, when nothing is). Asking again while it
    /// writes stops it, and the first ask says "Cancelled".
    pub async fn write_message(&self, folder: PathBuf, spec: chat_core::agent::AgentSpec) -> Result<Option<String>, GitFailure> {
        if let Some(running) = self.inner.lock().writing.remove(&folder) {
            running.abort();
            return Ok(None);
        }
        let root = self.root_of(&folder);
        let task = tokio::spawn(async move {
            let at = root.clone();
            let changes = blocking(move || git::changes_for_message(&at, MESSAGE_PATCH)).await?;
            let reply = chat_core::agent::ask_once(spec, root, commit_prompt(&changes)).await?;
            tidy_commit_message(&reply).ok_or_else(|| "The agent didn't write a message".to_string())
        });
        self.inner.lock().writing.insert(folder.clone(), task.abort_handle());
        let result = task.await;
        let mut state = self.inner.lock();
        // A later ask may have started its own meanwhile; only this one's goes.
        if state.writing.get(&folder).is_some_and(|h| h.is_finished()) {
            state.writing.remove(&folder);
        }
        drop(state);
        match result {
            Ok(Ok(message)) => Ok(Some(message)),
            Ok(Err(error)) => Err(GitFailure::new("Writing a commit message", error, 0)),
            Err(e) if e.is_cancelled() => Ok(None),
            Err(e) => Err(GitFailure::new("Writing a commit message", e.to_string(), 0)),
        }
    }

    /// Whether a commit message is being written for `folder`.
    pub fn writing(&self, folder: &Path) -> bool {
        self.inner.lock().writing.get(folder).is_some_and(|h| !h.is_finished())
    }

    /// The repository root a watched checkout was last read at, else the folder itself.
    fn root_of(&self, folder: &Path) -> PathBuf {
        self.inner.lock().sent.get(folder).and_then(|r| r.snapshot.as_ref()).map(|s| s.root.clone()).unwrap_or_else(|| folder.to_path_buf())
    }
}

impl Inner {
    fn lock(&self) -> std::sync::MutexGuard<'_, Watched> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Read one checkout and push it if it changed.
    async fn read(&self, folder: &Path) -> GitRead {
        let at = folder.to_path_buf();
        let read = blocking(move || GitRead::new(&at, git::snapshot(&at))).await;
        self.settle(vec![read.clone()]);
        read
    }

    async fn rescan(&self) {
        let trees: Vec<PathBuf> = self.lock().trees.keys().cloned().collect();
        if trees.is_empty() {
            return;
        }
        let started = Instant::now();
        let reads = blocking(move || trees.iter().map(|t| GitRead::new(t, git::snapshot(t))).collect::<Vec<_>>()).await;
        self.lock().cost = started.elapsed();
        self.settle(reads);
        self.sync_watcher();
    }

    /// Keep what was read, and push what differs from what went out last.
    fn settle(&self, reads: Vec<GitRead>) {
        let mut out = Vec::new();
        {
            let mut state = self.lock();
            for read in reads {
                // A checkout no view shows anymore isn't pushed.
                if !state.trees.contains_key(&read.folder) {
                    continue;
                }
                if state.sent.get(&read.folder) != Some(&read) {
                    state.sent.insert(read.folder.clone(), read.clone());
                    out.push(read);
                }
            }
        }
        for read in out {
            self.emit.emit(&event(&read.folder), serde_json::to_value(&read).unwrap_or_default());
        }
    }

    /// Watch the checkouts showing, and the repositories found in them.
    fn sync_watcher(&self) {
        let mut state = self.lock();
        let folders: Vec<PathBuf> = state.trees.keys().cloned().collect();
        let repos = state.sent.values().filter_map(|r| r.snapshot.as_ref()).map(|s| (s.root.clone(), s.git_dir.clone())).collect();
        if let Some(watcher) = &mut state.watcher {
            watcher.set(folders, repos);
        }
    }
}

/// What the agent is asked, around the changes.
pub fn commit_prompt(changes: &str) -> String {
    format!(
        "Write a git commit message for the changes below, following Conventional Commits: \
a `type(scope): summary` subject line (types such as feat, fix, refactor, perf, docs, test, build, ci, chore, style), \
in the imperative, lowercase, no trailing period, at most 72 characters; the scope only when one area clearly owns the change. \
Add a body after a blank line only when the subject can't carry the why, wrapped at 72 columns. \
Answer from the diff alone; don't run tools or read files. Reply with the commit message only: no preamble, \
no quotes, no code fences.\n\n<changes>\n{changes}\n</changes>"
    )
}

/// The reply without fences or a preamble an agent may add anyway.
pub fn tidy_commit_message(reply: &str) -> Option<String> {
    let mut text = reply.trim();
    if let Some(inner) = text.strip_prefix("```") {
        // Past the fence's language tag, up to the closing fence.
        let inner = inner.split_once('\n').map_or("", |(_, rest)| rest);
        text = inner.rsplit_once("```").map_or(inner, |(body, _)| body).trim();
    }
    let text = text.trim_matches('`').trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// History of `branch`, or of everything, unless the refs still point where `known` says.
pub fn log(root: &Path, branch: Option<&str>, known: Option<&str>) -> Result<Option<LogRead>, String> {
    let tips = format!("{}\n{}", git::tips(root), branch.unwrap_or(""));
    if known == Some(tips.as_str()) {
        return Ok(None);
    }
    let commits = git::log(root, git::LOG_LIMIT, branch)?;
    let graph = graph::layout(commits.iter().map(|c| (c.sha.as_str(), c.parents.as_slice())));
    Ok(Some(LogRead { tips, graph, commits, branches: git::branches(root).unwrap_or_default() }))
}

/// Settle the `index`th conflict in `file` as it was shown (`shown`, the
/// file's text then): refused when the file changed since.
pub fn resolve_conflict(file: &Path, shown: &str, index: usize, take: Take) -> Result<String, String> {
    let expected = git::conflict_pieces(shown)
        .into_iter()
        .filter_map(|p| match p {
            git::ConflictPiece::Block(b) => Some(b),
            git::ConflictPiece::Text(_) => None,
        })
        .nth(index)
        .ok_or("That conflict isn't there anymore.")?;
    git::resolve_conflict_in(file, index, &expected, take)
}

// ── Commands ────────────────────────────────────────────────────────────────

use tauri::State;

#[tauri::command]
pub async fn git_watch(git: State<'_, Git>, folder: PathBuf) -> Result<GitRead, ()> {
    Ok(git.watch(folder).await)
}

#[tauri::command]
pub fn git_unwatch(git: State<'_, Git>, folder: PathBuf) {
    git.unwatch(&folder);
}

#[tauri::command]
pub fn git_refresh(git: State<'_, Git>) {
    git.refresh();
}

#[tauri::command]
pub async fn git_operate(git: State<'_, Git>, folder: PathBuf, operation: Operation) -> Result<Done, GitFailure> {
    git.operate(folder, operation).await
}

#[tauri::command]
pub async fn git_init(git: State<'_, Git>, folder: PathBuf) -> Result<(), GitFailure> {
    git.init(folder).await
}

#[tauri::command]
pub async fn git_fetch_quietly(git: State<'_, Git>, folder: PathBuf) -> Result<bool, ()> {
    Ok(git.fetch_quietly(folder).await)
}

/// A commit message for `folder`'s changes, written by the default agent;
/// `None` when it was stopped (by asking again).
#[tauri::command]
pub async fn git_write_message(git: State<'_, Git>, app: State<'_, crate::state::App>, folder: PathBuf) -> Result<Option<String>, GitFailure> {
    let spec = app.with(|c| c.settings.agents.get(c.settings.agent).cloned()).ok_or_else(|| GitFailure::new("Writing a commit message", "No agent is set up.".into(), 0))?;
    git.write_message(folder, spec).await
}

#[tauri::command]
pub fn git_writing(git: State<'_, Git>, folder: PathBuf) -> bool {
    git.writing(&folder)
}

/// One side of a file's change: HEAD → index when `staged`, index → working tree otherwise.
#[tauri::command]
pub async fn git_diff(root: PathBuf, entry: Entry, staged: bool) -> Result<Diff, String> {
    blocking(move || git::diff(&root, &entry, staged)).await
}

#[tauri::command]
pub async fn git_resolve_conflict(file: PathBuf, shown: String, index: usize, take: Take) -> Result<String, String> {
    blocking(move || resolve_conflict(&file, &shown, index, take)).await
}

#[tauri::command]
pub async fn git_log(root: PathBuf, branch: Option<String>, known: Option<String>) -> Result<Option<LogRead>, String> {
    blocking(move || log(&root, branch.as_deref(), known.as_deref())).await
}

#[tauri::command]
pub async fn git_commit_detail(root: PathBuf, sha: String) -> Result<CommitDetail, String> {
    blocking(move || git::commit_detail(&root, &sha)).await
}

#[tauri::command]
pub async fn git_commit_diff(root: PathBuf, sha: String, parent: Option<String>, file: ChangedFile) -> Result<Diff, String> {
    blocking(move || git::commit_diff(&root, &sha, parent.as_deref(), &file)).await
}

/// A link to `file` (and `lines`, 1-based) on its repository's remote.
#[tauri::command]
pub async fn git_remote_link(file: PathBuf, lines: Option<(usize, usize)>, permalink: bool) -> Result<String, String> {
    blocking(move || git::remote_link(&file, lines, permalink)).await
}

/// Blame as the editor takes it: each line's commit (1-based lines at index
/// line - 1), with the commits listed once.
#[derive(Serialize)]
pub struct Blame {
    commits: Vec<BlameCommit>,
    lines: Vec<Option<usize>>,
}

#[derive(Serialize)]
pub struct BlameCommit {
    sha: String,
    author: String,
    time: i64,
    summary: String,
    committed: bool,
}

impl From<git::FileInfo> for Blame {
    fn from(info: git::FileInfo) -> Self {
        let commits = info.commits.into_iter().map(|c| BlameCommit { committed: c.committed(), sha: c.sha, author: c.author, time: c.time, summary: c.summary }).collect();
        Blame { commits, lines: info.blame }
    }
}

/// An open file's Git side: HEAD's text for change bars (empty when HEAD
/// doesn't have it, so every line shows as added) and blame.
#[derive(Serialize)]
pub struct FileGit {
    head: String,
    blame: Blame,
}

/// None outside a repository, or for a file Git ignores.
#[tauri::command]
pub async fn git_file_info(file: PathBuf) -> Option<FileGit> {
    blocking(move || git::file_info(&file)).await.map(|mut info| FileGit { head: std::mem::take(&mut info.head), blame: info.into() })
}

/// Blame for `text` as `file`'s contents (a diff's side); None outside a repository.
#[tauri::command]
pub async fn git_blame_text(file: PathBuf, text: String) -> Option<Blame> {
    blocking(move || git::blame_text(&file, &text)).await.map(Blame::from)
}

#[tauri::command]
pub async fn git_pull_request(root: PathBuf) -> Result<Option<PullRequest>, ()> {
    Ok(blocking(move || git::pull_request(&root)).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    /// What would have been pushed, by event.
    #[derive(Default)]
    struct Collect(Mutex<Vec<(String, serde_json::Value)>>);
    impl Emit for Collect {
        fn emit(&self, event: &str, payload: serde_json::Value) {
            self.0.lock().unwrap().push((event.to_owned(), payload));
        }
        fn emit_to(&self, _: &str, event: &str, payload: serde_json::Value) {
            self.emit(event, payload);
        }
    }

    fn repo(name: &str) -> PathBuf {
        let dir = dunce::canonicalize(std::env::temp_dir()).unwrap().join(format!("chat-git-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(&dir).output().unwrap().status.success(), "git {args:?}");
        git(&["init", "-q", "-b", "main"]);
        git(&["config", "user.email", "ada@example.com"]);
        git(&["config", "user.name", "Ada"]);
        git(&["config", "commit.gpgsign", "false"]);
        dir
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    #[test]
    fn stages_commits_and_pushes_snapshots() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let dir = repo("flow");
        let emit = Arc::new(Collect::default());
        let g = rt.block_on(async { Git::new(emit.clone(), &tokio::runtime::Handle::current()) });
        rt.block_on(async {
            std::fs::write(dir.join("a.txt"), "one\ntwo\n").unwrap();
            let read = g.watch(dir.clone()).await;
            let snap = read.snapshot.unwrap_or_else(|| panic!("a repository: {:?}", read.error));
            assert_eq!(snap.entries.len(), 1);
            assert!(snap.entries[0].untracked());
            assert_eq!(snap.entries[0].unstaged_stat, Some((2, 0)));
            assert!(emit.0.lock().unwrap().iter().any(|(e, _)| *e == event(&dir)), "the first reading goes out");

            g.operate(dir.clone(), Operation::Stage(vec!["a.txt".into()])).await.unwrap();
            let staged = g.inner.lock().sent[&dir].snapshot.clone().unwrap();
            assert!(staged.entries[0].staged() && !staged.entries[0].unstaged());
            let diff = git::diff(&dir, &staged.entries[0], true).unwrap();
            assert!(matches!(diff, Diff::Text { ref old, ref new } if old.is_empty() && new == "one\ntwo\n"));

            // A failure says what Git printed, and the line for a toast.
            let failed = g.operate(dir.clone(), Operation::Commit("  ".into())).await.unwrap_err();
            assert_eq!(failed.what, "Commit");
            assert_eq!(failed.summary.as_deref(), Some("Enter a commit message."));

            g.operate(dir.clone(), Operation::Commit("feat: add a".into())).await.unwrap();
            let done = g.inner.lock().sent[&dir].snapshot.clone().unwrap();
            assert!(done.entries.is_empty());
            assert_eq!(done.last_commit.as_ref().map(|c| c.subject().to_owned()).as_deref(), Some("feat: add a"));

            // Nothing changed: nothing more goes out.
            let before = emit.0.lock().unwrap().len();
            g.rescan().await;
            assert_eq!(emit.0.lock().unwrap().len(), before);

            // A push with no remote fails, with output for the tab.
            let push = g.operate(dir.clone(), Operation::Push).await.unwrap_err();
            assert_eq!(push.what, "Push");
            assert!(!push.output.is_empty());

            g.operate(dir.clone(), Operation::CreateBranch("feat/x".into())).await.unwrap();
            assert_eq!(g.inner.lock().sent[&dir].snapshot.as_ref().unwrap().branch, "feat/x");
            assert!(g.operate(dir.clone(), Operation::CreateBranch("bad name".into())).await.is_err());

            // Stash and pop back.
            std::fs::write(dir.join("a.txt"), "one\n").unwrap();
            g.operate(dir.clone(), Operation::Stash { staged_only: false }).await.unwrap();
            assert_eq!(g.inner.lock().sent[&dir].snapshot.as_ref().unwrap().stashes.len(), 1);
            g.operate(dir.clone(), Operation::StashPop(0)).await.unwrap();
            let popped = g.inner.lock().sent[&dir].snapshot.clone().unwrap();
            assert!(popped.stashes.is_empty() && popped.entries.len() == 1);

            // Discarding an unstaged edit puts the file back.
            g.operate(dir.clone(), Operation::Discard { entries: popped.entries.clone(), staged: false }).await.unwrap();
            assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\ntwo\n");

            g.operate(dir.clone(), Operation::UndoCommit).await.unwrap();
            let undone = g.inner.lock().sent[&dir].snapshot.clone().unwrap();
            assert!(undone.last_commit.is_none() && undone.entries[0].staged(), "undoing keeps the changes staged");

            g.unwatch(&dir);
            assert!(g.inner.lock().trees.is_empty());
        });
        drop(g);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn not_a_repository_reads_as_an_error_until_init() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        let dir = dunce::canonicalize(std::env::temp_dir()).unwrap().join(format!("chat-git-none-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let g = rt.block_on(async { Git::new(Arc::new(Collect::default()), &tokio::runtime::Handle::current()) });
        rt.block_on(async {
            let read = g.watch(dir.clone()).await;
            // Unless the temp folder sits in a repository itself.
            if read.snapshot.is_none() {
                assert!(read.error.as_deref().unwrap_or_default().contains("not a git repository"));
                g.init(dir.clone()).await.unwrap();
                assert!(g.inner.lock().sent[&dir].snapshot.is_some());
            }
        });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn history_graph_and_commit_detail() {
        let dir = repo("log");
        for (file, message) in [("a", "first"), ("b", "second")] {
            std::fs::write(dir.join(file), file).unwrap();
            git(&dir, &["add", "."]);
            git(&dir, &["commit", "-q", "-m", message]);
        }
        let read = log(&dir, None, None).unwrap().unwrap();
        assert_eq!(read.commits.len(), 2);
        assert_eq!(read.graph.rows.len(), 2);
        assert_eq!(read.commits[0].subject, "second");
        assert_eq!(read.branches, vec!["main".to_string()]);
        assert!(log(&dir, None, Some(&read.tips)).unwrap().is_none(), "nothing moved, nothing read");
        assert!(log(&dir, Some("main"), Some(&read.tips)).unwrap().is_some(), "another branch is another read");
        let detail = git::commit_detail(&dir, &read.commits[0].sha).unwrap();
        assert_eq!(detail.files.len(), 1);
        let diff = git::commit_diff(&dir, &detail.sha, detail.parents.first().map(String::as_str), &detail.files[0]).unwrap();
        assert!(matches!(diff, Diff::Text { ref old, ref new } if old.is_empty() && new == "b"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settles_conflicts_block_by_block() {
        let dir = repo("conflict");
        std::fs::write(dir.join("f.txt"), "top\nmid\nend\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "base"]);
        git(&dir, &["switch", "-q", "-c", "other"]);
        std::fs::write(dir.join("f.txt"), "top\ntheirs\nend\n").unwrap();
        git(&dir, &["commit", "-q", "-am", "theirs"]);
        git(&dir, &["switch", "-q", "main"]);
        std::fs::write(dir.join("f.txt"), "top\nours\nend\n").unwrap();
        git(&dir, &["commit", "-q", "-am", "ours"]);
        git(&dir, &["merge", "-q", "other"]);
        let snap = git::snapshot(&dir).unwrap();
        assert_eq!(snap.conflicts(), 1);
        let file = dir.join("f.txt");
        let shown = std::fs::read_to_string(&file).unwrap();
        assert!(resolve_conflict(&file, "no markers\n", 0, Take::Current).is_err());
        let settled = resolve_conflict(&file, &shown, 0, Take::Both).unwrap();
        assert_eq!(settled, "top\nours\ntheirs\nend\n");
        // The file moved on: the old view can't settle it again.
        assert!(resolve_conflict(&file, &shown, 0, Take::Current).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn commit_messages_lose_their_fences() {
        assert_eq!(tidy_commit_message("  feat: add x\n").as_deref(), Some("feat: add x"));
        assert_eq!(tidy_commit_message("```text\nfix(git): y\n\nbody\n```").as_deref(), Some("fix(git): y\n\nbody"));
        assert_eq!(tidy_commit_message("`chore: z`").as_deref(), Some("chore: z"));
        assert_eq!(tidy_commit_message(" \n"), None);
        assert_eq!(summary("hint: x\nfatal: no upstream\n").as_deref(), Some("no upstream"));
        assert_eq!(summary("plain\n").as_deref(), Some("plain"));
    }

    #[test]
    fn operations_read_from_the_interface() {
        let op: Operation = serde_json::from_value(serde_json::json!({ "kind": "pull", "value": { "rebase": true } })).unwrap();
        assert_eq!(operation_name(&op), "Pull");
        let op: Operation = serde_json::from_value(serde_json::json!({ "kind": "push" })).unwrap();
        assert!(matches!(op, Operation::Push));
        let op: Operation = serde_json::from_value(serde_json::json!({ "kind": "stage", "value": ["a.rs"] })).unwrap();
        assert!(matches!(op, Operation::Stage(ref p) if p == &[PathBuf::from("a.rs")]));
        assert_ne!(key(Path::new("/a")), key(Path::new("/b")));
        assert!(event(Path::new("/x y/z.w")).chars().all(|c| c.is_ascii_alphanumeric() || c == ':'));
    }
}
