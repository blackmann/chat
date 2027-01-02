//! What the interface is shown of the app's state: projects on the rail,
//! each project's threads, a thread's details and blocks, busy threads and
//! usage limits. Core's `Project` and `Thread` aren't serializable (they hold
//! live sessions), so these are built from them, and only sent when they
//! differ from what was sent last.
use crate::state::Core;
use chat_core::{
    agent::{RateLimit, Setting, Step},
    model::{Block, ProjectId, Retry, Sender, Thread, ThreadState, Touch},
    settings::ThreadSort,
    task::Task,
};
use serde::Serialize;
use std::{collections::BTreeMap, path::PathBuf};

/// How long a project goes without activity before its colour greys out.
pub const STALE_MS: i64 = 48 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ProjectView {
    pub id: ProjectId,
    /// What its threads and picks are filed under; empty for chats.
    pub key: String,
    pub name: String,
    /// `None` for chats.
    pub path: Option<PathBuf>,
    pub folders: Vec<PathBuf>,
    /// The picture as picked, and what's drawn for it.
    pub icon: Option<PathBuf>,
    pub icon_drawn: Option<PathBuf>,
    /// Its colour, from its path: `None` for chats.
    pub hue: Option<Hue>,
    /// Untouched for two days: drawn grey.
    pub stale: bool,
    /// Folded into the rail's tile of stale projects.
    pub folded: bool,
    pub unread: bool,
    /// How many threads are unread, for the rail's badge.
    pub unread_count: usize,
    pub running: bool,
    pub waiting: bool,
    pub last_active: Option<i64>,
}

/// A project's colour as the GPUI app drew it: hue in degrees, saturation,
/// and how much lighter than the theme's base lightness (0.40 light, 0.62
/// dark) it is, so the interface can pick the base for its theme.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Hue {
    pub h: f32,
    pub s: f32,
    pub l: f32,
}

/// From the whole path, so no two folders share one by name alone. FNV-1a,
/// so it doesn't change between Rust releases.
pub fn hue(path: &std::path::Path) -> Hue {
    let key = path.to_string_lossy();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in key.bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    Hue { h: (hash % 360) as f32, s: 0.55 + ((hash >> 16) % 30) as f32 / 100., l: ((hash >> 32) % 10) as f32 / 100. }
}

/// A thread as the thread list shows it.
#[derive(Clone, PartialEq, Serialize)]
pub struct ThreadSummary {
    pub id: usize,
    /// Its saved id, once it has one: what links and other threads name it by.
    pub row: Option<i64>,
    pub project: ProjectId,
    pub title: String,
    pub state: ThreadState,
    pub unread: bool,
    pub agent: usize,
    pub agent_name: String,
    /// What its last turn ran on, as people say it, once one has told.
    pub model: Option<String>,
    /// Nothing said in it yet.
    pub blank: bool,
    pub parent: Option<i64>,
    pub root: Option<i64>,
    /// A hand-off's child, left out of the list.
    pub hidden: bool,
    pub created_at: Option<i64>,
    pub active_at: Option<i64>,
    pub turn_began: Option<i64>,
    /// Hand-offs of its own still going.
    pub children_running: usize,
    pub queued: usize,
    pub interrupted: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct QueuedView {
    pub shown: String,
    pub from: Sender,
}

/// A file's net change across the thread, without its text (see `change_sides`).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChangeSummary {
    pub path: PathBuf,
    pub created: bool,
    pub adds: usize,
    pub dels: usize,
}

/// Everything about a thread but its blocks.
#[derive(Clone, PartialEq, Serialize)]
pub struct ThreadMeta {
    pub id: usize,
    pub row: Option<i64>,
    pub project: ProjectId,
    pub title: String,
    pub state: ThreadState,
    pub unread: bool,
    pub agent: usize,
    pub agent_name: String,
    /// A session is running (or starting) for it.
    pub live: bool,
    /// The session has opened and takes prompts.
    pub ready: bool,
    pub supports_steering: bool,
    pub settings: Vec<Setting>,
    pub plan: Vec<(Step, String)>,
    /// Context window use: used, size.
    pub usage: Option<(u64, u64)>,
    pub cost: Option<(f64, String)>,
    pub commands: Vec<(String, String)>,
    /// Why the connection is down, when it wasn't closed on purpose.
    pub problem: Option<String>,
    pub queued: Vec<QueuedView>,
    pub worktrees: BTreeMap<PathBuf, PathBuf>,
    /// Ways to go on from a failed turn, the best first.
    pub retries: Vec<Retry>,
    /// Cut off by a stop or by quitting: sending nothing continues it.
    pub interrupted: bool,
    pub awaiting_user: bool,
    /// Saved blocks not read in yet: `blocks` is empty until they are.
    pub unloaded: bool,
    pub parent: Option<i64>,
    pub root: Option<i64>,
    pub hidden: bool,
    pub turn_began: Option<i64>,
    pub created_at: Option<i64>,
    pub active_at: Option<i64>,
    /// Files the agent read or changed, most recent first.
    pub files: Vec<(PathBuf, Touch)>,
    pub changes: Vec<ChangeSummary>,
    /// Hand-offs this thread started, oldest first.
    pub tasks: Vec<Task>,
    /// The hand-off this thread is doing, when it's a child.
    pub task: Option<Task>,
}

/// A changed block, at its place in the thread.
#[derive(Clone, Debug, Serialize)]
pub struct BlockAt {
    pub index: usize,
    pub block: serde_json::Value,
}

/// What changed in a thread since the last patch. `len` is how many blocks
/// there are now: a list longer than that is cut to it. Patches with a `seq`
/// at or below the snapshot's were already in it.
#[derive(Clone, Serialize)]
pub struct ThreadPatch {
    pub id: usize,
    pub seq: u64,
    pub meta: Option<ThreadMeta>,
    pub blocks: Vec<BlockAt>,
    pub len: usize,
}

/// A thread whole, as `watch_thread` gives it.
#[derive(Clone, Serialize)]
pub struct ThreadSnapshot {
    pub seq: u64,
    pub meta: ThreadMeta,
    pub blocks: Vec<serde_json::Value>,
}

/// A busy thread, in any project.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WorkingEntry {
    pub project: ProjectId,
    pub project_name: String,
    pub thread: usize,
    pub title: String,
    pub waiting: bool,
    pub since: Option<i64>,
}

/// One agent's usage limits, shorter windows first.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AgentLimits {
    pub agent: usize,
    pub agent_name: String,
    pub limits: Vec<LimitView>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LimitView {
    #[serde(flatten)]
    pub limit: RateLimit,
    pub short_name: String,
    pub long_name: String,
}

/// The order the list shows threads in, as the GPUI app had it: new (blank)
/// threads lead, then newest first by `sort`, busy ones counting as now, and
/// ones with no times last. Ties keep the stored order. Hidden children follow.
pub fn thread_order(threads: &[Thread], sort: ThreadSort) -> Vec<usize> {
    let now = chat_core::model::now_ms();
    let key = |t: &Thread| {
        if t.is_blank() {
            return Some(now);
        }
        match sort {
            ThreadSort::LastActive if t.state.busy() => Some(now),
            ThreadSort::LastActive => t.active_at,
            ThreadSort::Created => t.started(),
        }
    };
    let mut order: Vec<(bool, bool, Option<i64>, usize)> = threads.iter().enumerate().map(|(i, t)| (!t.hidden, t.is_blank(), key(t), i)).collect();
    order.sort_by(|a, b| (b.0, b.1, b.2).cmp(&(a.0, a.1, a.2)));
    order.into_iter().map(|(.., i)| i).collect()
}

impl Core {
    pub fn agent_name_of(&self, agent: usize) -> String {
        self.settings.agents.get(agent).map_or_else(|| "Agent".into(), |a| a.name.clone())
    }

    pub fn project_views(&self) -> Vec<ProjectView> {
        let now = chat_core::model::now_ms();
        let main = self.main_project();
        let last = |p: &chat_core::model::Project| p.threads.iter().filter_map(|t| if t.state.busy() { Some(now) } else { t.active_at }).max();
        let stale = |p: &chat_core::model::Project| last(p).is_some_and(|at| now - at > STALE_MS);
        // Stale projects with nothing to show fold into one tile, once there are more than two.
        let folds: Vec<bool> = self
            .projects
            .iter()
            .map(|p| p.path.is_some() && Some(p.id) != main && stale(p) && !p.threads.iter().any(|t| t.unread || t.state.busy()))
            .collect();
        let fold = folds.iter().filter(|f| **f).count() > 2;
        self.projects
            .iter()
            .zip(folds)
            .map(|(p, folded)| ProjectView {
                id: p.id,
                key: p.key(),
                name: p.name.clone(),
                path: p.path.clone(),
                folders: p.folders.clone(),
                icon: p.icon.clone(),
                icon_drawn: p.icon_drawn.clone(),
                hue: p.path.as_deref().map(hue),
                stale: stale(p),
                folded: fold && folded,
                unread: p.threads.iter().any(|t| t.unread),
                unread_count: p.threads.iter().filter(|t| t.unread).count(),
                running: p.threads.iter().any(|t| t.state == ThreadState::Running),
                waiting: p.threads.iter().any(|t| t.state == ThreadState::Waiting),
                last_active: p.threads.iter().filter(|t| !t.state.busy()).filter_map(|t| t.active_at).max(),
            })
            .collect()
    }

    pub fn thread_summary(&self, p: usize, i: usize) -> ThreadSummary {
        let project = &self.projects[p];
        let t = &project.threads[i];
        ThreadSummary {
            id: t.id,
            row: t.stored,
            project: project.id,
            title: t.title.to_string(),
            state: t.state,
            unread: t.unread,
            agent: t.agent,
            agent_name: self.agent_name_of(t.agent),
            model: t.last_model.as_deref().map(chat_core::stats::model_name),
            blank: t.is_blank(),
            parent: t.parent,
            root: t.root,
            hidden: t.hidden,
            created_at: t.created_at,
            active_at: t.active_at,
            turn_began: t.turn_began,
            children_running: self.children_running(t).unwrap_or(0),
            queued: t.queued.len(),
            interrupted: t.interrupted(),
        }
    }

    /// A project's threads in the order the list shows them.
    pub fn thread_summaries(&self, p: usize) -> Vec<ThreadSummary> {
        thread_order(&self.projects[p].threads, self.settings.thread_sort).into_iter().map(|i| self.thread_summary(p, i)).collect()
    }

    pub fn thread_meta(&self, p: usize, i: usize, changes: Vec<ChangeSummary>) -> ThreadMeta {
        let project = &self.projects[p];
        let t = &project.threads[i];
        ThreadMeta {
            id: t.id,
            row: t.stored,
            project: project.id,
            title: t.title.to_string(),
            state: t.state,
            unread: t.unread,
            agent: t.agent,
            agent_name: self.agent_name_of(t.agent),
            live: t.session.is_some(),
            ready: t.ready,
            supports_steering: t.supports_steering,
            settings: t.settings.clone(),
            plan: t.plan.clone(),
            usage: t.usage,
            cost: t.cost.clone(),
            commands: t.commands.clone(),
            problem: t.problem.clone(),
            queued: t.queued.iter().map(|q| QueuedView { shown: q.shown.to_string(), from: q.from.clone() }).collect(),
            worktrees: t.worktrees.clone(),
            retries: t.retries(),
            interrupted: t.interrupted(),
            awaiting_user: t.awaiting_user(),
            unloaded: t.unloaded,
            parent: t.parent,
            root: t.root,
            hidden: t.hidden,
            turn_began: t.turn_began,
            created_at: t.created_at,
            active_at: t.active_at,
            files: t.files(),
            changes,
            tasks: t.stored.map(|row| self.tasks.iter().filter(|k| k.parent == row).cloned().collect()).unwrap_or_default(),
            task: t.stored.and_then(|row| self.tasks.iter().rev().find(|k| k.child == row).cloned()),
        }
    }

    pub fn working(&self) -> Vec<WorkingEntry> {
        let mut entries: Vec<WorkingEntry> = self
            .projects
            .iter()
            .flat_map(|project| {
                project.threads.iter().filter(|t| t.state.busy()).map(move |t| WorkingEntry {
                    project: project.id,
                    project_name: project.name.clone(),
                    thread: t.id,
                    title: t.title.to_string(),
                    waiting: t.state == ThreadState::Waiting,
                    since: t.turn_began,
                })
            })
            .collect();
        // Those waiting on the person first, then the longest running.
        entries.sort_by_key(|e| (!e.waiting, e.since.unwrap_or(i64::MAX)));
        entries
    }

    pub fn limit_views(&self) -> Vec<AgentLimits> {
        let mut out: Vec<AgentLimits> = self
            .limits
            .iter()
            .map(|(&agent, by_window)| {
                let mut limits: Vec<LimitView> =
                    by_window.values().map(|l| LimitView { limit: l.clone(), short_name: l.short_name(), long_name: l.long_name() }).collect();
                limits.sort_by(|a, b| a.limit.rank().cmp(&b.limit.rank()).then_with(|| a.limit.window.cmp(&b.limit.window)));
                AgentLimits { agent, agent_name: self.agent_name_of(agent), limits }
            })
            .collect();
        out.sort_by_key(|a| a.agent);
        out
    }
}

/// A thread's net changes, counted.
pub fn changes(t: &Thread) -> Vec<ChangeSummary> {
    t.changes().into_iter().map(|c| ChangeSummary { created: c.old.is_none(), path: c.path, adds: c.adds, dels: c.dels }).collect()
}

/// A cheap fingerprint of what `changes` depends on: finished edits.
pub fn changes_key(t: &Thread) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for tool in chat_core::model::tools(&t.blocks) {
        if tool.status == chat_core::agent::Status::Done {
            for d in &tool.diffs {
                d.path.hash(&mut h);
                d.old.as_ref().map(|o| o.len()).hash(&mut h);
                d.new.len().hash(&mut h);
            }
        }
    }
    h.finish()
}

/// A block's JSON text and its hash, to tell whether it changed.
pub fn block_body(block: &Block) -> (String, u64) {
    use std::hash::{Hash, Hasher};
    let body = serde_json::to_string(block).unwrap_or_default();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    body.hash(&mut h);
    (body, h.finish())
}
