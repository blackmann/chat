//! The app's state, shared by commands, agents' event streams and the tool
//! socket: settings, projects and their threads, live sessions, hand-offs and
//! usage limits. It sits behind one lock, taken briefly and never across an
//! await or while emitting. What changed is marked as it changes and pushed
//! to the interface by a flusher, at most about 30 times a second.
use crate::{
    browser,
    emit::{self, Emit},
    saving,
    view::{self, ThreadMeta},
};
use chat_core::{
    agent::RateLimit,
    model::{Project, ProjectId, Thread},
    settings::Settings,
    store::Store,
    task::Task,
};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, RwLock, Weak},
    time::Duration,
};
use tokio::runtime::Handle;

/// Agent processes kept running at once. Past this, the least recently shown
/// idle thread's agent is stopped; its session reopens when it is shown again.
pub const LIVE_SESSIONS: usize = 4;
/// The window the app opens with, whose place is remembered for the next launch.
pub const MAIN: &str = "main";
/// How often pushes to the interface go at most.
const FRAME: Duration = Duration::from_millis(33);

/// How the app is started.
#[derive(Clone, Copy)]
pub struct Options {
    /// Listen for agents' tool calls (`worktree_tool`). Only one app per process can.
    pub listen: bool,
    /// Post system notifications.
    pub notify: bool,
}

pub struct Shared {
    core: Mutex<Core>,
    pub emit: Arc<dyn Emit>,
    pub rt: Handle,
    wake: tokio::sync::Notify,
    /// What answers agents' browser and canvas tools; `NotReady` until the browser is up.
    pub browser: RwLock<Arc<dyn browser::Tools>>,
    pub files: crate::files::Watch,
}

/// A handle on the app's state, cheap to clone.
#[derive(Clone)]
pub struct App(pub Arc<Shared>);

/// What a window shows.
#[derive(Clone, Debug, Default)]
pub struct Place {
    pub project: Option<ProjectId>,
    pub thread: Option<usize>,
    /// The window has focus: what it shows is being seen.
    pub active: bool,
}

/// What changed since the last push.
#[derive(Default)]
pub struct Dirty {
    pub projects: bool,
    pub lists: HashSet<ProjectId>,
    pub threads: HashSet<usize>,
    pub settings: bool,
    pub limits: bool,
    pub working: bool,
}
impl Dirty {
    fn any(&self) -> bool {
        self.projects || !self.lists.is_empty() || !self.threads.is_empty() || self.settings || self.limits || self.working
    }
}

/// What was pushed last, so only differences go out.
#[derive(Default)]
struct Sent {
    projects: Option<Vec<view::ProjectView>>,
    lists: HashMap<ProjectId, Vec<view::ThreadSummary>>,
    threads: HashMap<usize, SentThread>,
    working: Option<Vec<view::WorkingEntry>>,
    limits: Option<Vec<view::AgentLimits>>,
}

#[derive(Default)]
struct SentThread {
    blocks: Vec<u64>,
    meta: Option<ThreadMeta>,
    changes_key: u64,
    changes: Vec<view::ChangeSummary>,
}

pub struct Core {
    pub settings: Settings,
    pub projects: Vec<Project>,
    pub next_thread: usize,
    /// Where threads are saved; `None` when the database couldn't be opened.
    pub store: Option<Store>,
    /// Threads with a running agent, least recently shown first.
    pub live: Vec<usize>,
    /// Hand-offs from one thread to a child (`delegate_task`), saved with the threads.
    pub tasks: Vec<Task>,
    /// Agents' `thread_wait` calls still waiting on a thread's turn to end.
    pub waits: Vec<crate::threads::ThreadWait>,
    pub(crate) waits_watched: bool,
    /// The usage limits each agent (by index) last reported, by window.
    pub limits: HashMap<usize, HashMap<String, RateLimit>>,
    /// What each window shows, by label.
    pub windows: HashMap<String, Place>,
    /// The thread last shown in each project, to go back to.
    pub returns: HashMap<ProjectId, usize>,
    /// Threads the interface follows, with how many views follow each.
    pub watched: HashMap<usize, usize>,
    /// Threads whose saved blocks are being read.
    pub loading: HashSet<usize>,
    /// Folders and files opened with the app before the interface asked.
    pub pending_opens: Vec<crate::commands::Opened>,
    pub(crate) saving: bool,
    pub(crate) settings_saving: bool,
    pub(crate) notify: bool,
    pub dirty: Dirty,
    sent: Sent,
    seq: u64,
    pub(crate) writer: std::sync::mpsc::Sender<saving::Job>,
    pub rt: Handle,
    pub me: Weak<Shared>,
}

impl App {
    /// Load settings, projects, threads and hand-offs, and start listening
    /// for agents' tools. Nothing connects until a thread is shown.
    pub fn new(emit: Arc<dyn Emit>, rt: Handle, options: Options) -> App {
        let settings = Settings::load();
        let mut projects = vec![Project::chats()];
        projects.extend(settings.projects.iter().filter(|p| p.path.is_dir()).cloned().map(Project::open));
        let mut next_thread = 0;
        let mut store = Store::open();
        if let Some(store) = &store {
            for project in &mut projects {
                project.threads = store.load(project, &settings.agents, settings.agent, &mut next_thread);
            }
        }
        // What was last reported shows until each agent is asked again.
        let mut limits: HashMap<usize, HashMap<String, RateLimit>> = HashMap::new();
        if let Some(store) = &mut store {
            for (name, limit) in store.load_limits(chrono::Utc::now().timestamp()) {
                if let Some(agent) = settings.agents.iter().position(|a| a.name == name) {
                    limits.entry(agent).or_default().insert(limit.window.clone(), limit);
                }
            }
        }
        let tasks = store.as_ref().map(|s| s.load_tasks()).unwrap_or_default();
        let writer = saving::writer();
        let shared = Arc::new_cyclic(|me: &Weak<Shared>| Shared {
            core: Mutex::new(Core {
                settings,
                projects,
                next_thread,
                store,
                live: Vec::new(),
                tasks,
                waits: Vec::new(),
                waits_watched: false,
                limits,
                windows: HashMap::new(),
                returns: HashMap::new(),
                watched: HashMap::new(),
                loading: HashSet::new(),
                pending_opens: Vec::new(),
                saving: false,
                settings_saving: false,
                notify: options.notify,
                dirty: Dirty::default(),
                sent: Sent::default(),
                seq: 0,
                writer,
                rt: rt.clone(),
                me: me.clone(),
            }),
            files: crate::files::Watch::new(emit.clone()),
            emit,
            rt,
            wake: tokio::sync::Notify::new(),
            browser: RwLock::new(Arc::new(browser::NotReady)),
        });
        let app = App(shared);
        app.start_flusher();
        // Before any agent starts, so each one is offered Chat's tools.
        if options.listen {
            crate::tools::listen(&app);
        }
        app.with(|c| c.recover_tasks());
        app
    }

    /// Work on the state. What `f` marks changed goes out on the next push.
    pub fn with<R>(&self, f: impl FnOnce(&mut Core) -> R) -> R {
        let mut core = self.0.core.lock().unwrap_or_else(|e| e.into_inner());
        let out = f(&mut core);
        let wake = core.dirty.any();
        drop(core);
        if wake {
            self.0.wake.notify_one();
        }
        out
    }

    pub fn downgrade(&self) -> Weak<Shared> {
        Arc::downgrade(&self.0)
    }
    pub fn upgrade(weak: &Weak<Shared>) -> Option<App> {
        weak.upgrade().map(App)
    }

    /// Push what changed now, rather than on the next frame.
    pub fn flush(&self) {
        let out = self.with(|c| c.payloads());
        for (to, event, payload) in out {
            match to {
                Some(window) => self.0.emit.emit_to(&window, &event, payload),
                None => self.0.emit.emit(&event, payload),
            }
        }
    }

    /// Pushes go out a frame apart at most, so a burst of streamed chunks is
    /// one patch per thread.
    fn start_flusher(&self) {
        let weak = self.downgrade();
        self.0.rt.spawn(async move {
            loop {
                let Some(app) = App::upgrade(&weak) else { return };
                // Woken now and then regardless, so an app let go of isn't kept alive by this.
                let woken = tokio::time::timeout(Duration::from_millis(500), app.0.wake.notified()).await.is_ok();
                if woken {
                    app.flush();
                }
                drop(app);
                if woken {
                    tokio::time::sleep(FRAME).await;
                }
            }
        });
    }

    /// Spawn `f` on the app's runtime with the app, if it's still there.
    pub fn spawn<F>(&self, f: impl FnOnce(App) -> F + Send + 'static)
    where
        F: std::future::Future<Output = ()> + Send + 'static,
    {
        let app = self.clone();
        self.0.rt.spawn(async move { f(app).await });
    }
}

impl Core {
    /// The app, for work that has to come back to the state later.
    pub fn app(&self) -> Option<App> {
        App::upgrade(&self.me)
    }

    // ── Finding things ──────────────────────────────────────────────────────

    /// Where the thread with in-memory id `id` is: project and position.
    pub fn thread_at(&self, id: usize) -> Option<(usize, usize)> {
        self.projects.iter().enumerate().find_map(|(p, project)| project.threads.iter().position(|t| t.id == id).map(|i| (p, i)))
    }
    pub fn thread(&self, id: usize) -> Option<&Thread> {
        self.projects.iter().flat_map(|p| &p.threads).find(|t| t.id == id)
    }
    pub fn thread_mut(&mut self, id: usize) -> Option<&mut Thread> {
        self.projects.iter_mut().flat_map(|p| &mut p.threads).find(|t| t.id == id)
    }
    pub fn project_index(&self, id: ProjectId) -> Option<usize> {
        self.projects.iter().position(|p| p.id == id)
    }
    /// The project the main window shows.
    pub fn main_project(&self) -> Option<ProjectId> {
        self.windows.get(MAIN).and_then(|w| w.project)
    }
    /// Whether the thread shows in a window with focus.
    pub fn seen(&self, id: usize) -> bool {
        self.windows.values().any(|w| w.active && w.thread == Some(id))
    }
    /// Whether any window shows the thread, focused or not.
    pub fn showing(&self, id: usize) -> bool {
        self.windows.values().any(|w| w.thread == Some(id))
    }

    // ── Marking changes ─────────────────────────────────────────────────────

    /// A thread changed: its view, its project's list and the rail follow.
    pub fn changed(&mut self, id: usize) {
        self.dirty.threads.insert(id);
        if let Some((p, _)) = self.thread_at(id) {
            self.dirty.lists.insert(self.projects[p].id);
        }
        self.dirty.projects = true;
        self.dirty.working = true;
    }
    /// Every thread may have changed (a hand-off's status, say).
    pub fn changed_all(&mut self) {
        let ids: Vec<usize> = self.projects.iter().flat_map(|p| p.threads.iter().map(|t| t.id)).collect();
        for id in ids {
            self.changed(id);
        }
    }
    pub fn projects_changed(&mut self) {
        self.dirty.projects = true;
        let ids: Vec<ProjectId> = self.projects.iter().map(|p| p.id).collect();
        self.dirty.lists.extend(ids);
        self.dirty.working = true;
    }
    pub fn settings_changed(&mut self) {
        self.dirty.settings = true;
    }

    // ── Pushing ─────────────────────────────────────────────────────────────

    fn next_seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    /// What to emit for everything marked changed that differs from what
    /// the interface last got: (window, event, payload).
    pub fn payloads(&mut self) -> Vec<(Option<String>, String, serde_json::Value)> {
        let dirty = std::mem::take(&mut self.dirty);
        let mut out = Vec::new();
        let json = |v: &dyn erased::Json| v.to_json();
        if dirty.settings {
            out.push((None, emit::SETTINGS.to_string(), json(&self.settings)));
        }
        if dirty.projects {
            let now = self.project_views();
            if self.sent.projects.as_ref() != Some(&now) {
                out.push((None, emit::PROJECTS.to_string(), json(&now)));
                self.sent.projects = Some(now);
            }
        }
        for project in dirty.lists {
            let Some(p) = self.project_index(project) else {
                self.sent.lists.remove(&project);
                continue;
            };
            let now = self.thread_summaries(p);
            if self.sent.lists.get(&project) != Some(&now) {
                out.push((None, emit::threads(project), serde_json::json!({ "project": project, "threads": now })));
                self.sent.lists.insert(project, now);
            }
        }
        for id in dirty.threads {
            if !self.watched.contains_key(&id) {
                continue;
            }
            if let Some(patch) = self.thread_patch(id) {
                out.push((None, emit::thread(id), json(&patch)));
            }
        }
        if dirty.working {
            let now = self.working();
            if self.sent.working.as_ref() != Some(&now) {
                out.push((None, emit::WORKING.to_string(), json(&now)));
                self.sent.working = Some(now);
            }
        }
        if dirty.limits {
            let now = self.limit_views();
            if self.sent.limits.as_ref() != Some(&now) {
                out.push((None, emit::LIMITS.to_string(), json(&now)));
                self.sent.limits = Some(now);
            }
        }
        out
    }

    /// What changed in a followed thread since its last patch, if anything.
    pub fn thread_patch(&mut self, id: usize) -> Option<view::ThreadPatch> {
        let (p, i) = self.thread_at(id)?;
        let mut sent = self.sent.threads.remove(&id).unwrap_or_default();
        let t = &self.projects[p].threads[i];
        let mut blocks = Vec::new();
        let mut hashes = Vec::with_capacity(t.blocks.len());
        for (index, block) in t.blocks.iter().enumerate() {
            let (body, hash) = view::block_body(block);
            if sent.blocks.get(index) != Some(&hash) {
                blocks.push(view::BlockAt { index, block: serde_json::from_str(&body).unwrap_or_default() });
            }
            hashes.push(hash);
        }
        let len_changed = hashes.len() != sent.blocks.len();
        sent.blocks = hashes;
        let key = view::changes_key(t);
        if key != sent.changes_key {
            sent.changes = view::changes(t);
            sent.changes_key = key;
        }
        let meta = self.thread_meta(p, i, sent.changes.clone());
        let meta = (sent.meta.as_ref() != Some(&meta)).then(|| {
            sent.meta = Some(meta.clone());
            meta
        });
        let len = sent.blocks.len();
        self.sent.threads.insert(id, sent);
        if meta.is_none() && blocks.is_empty() && !len_changed {
            return None;
        }
        Some(view::ThreadPatch { id, seq: self.next_seq(), meta, blocks, len })
    }

    /// A thread whole, and from now on followed: later changes come as patches.
    pub fn snapshot(&mut self, id: usize) -> Option<view::ThreadSnapshot> {
        let (p, i) = self.thread_at(id)?;
        let t = &self.projects[p].threads[i];
        let mut sent = SentThread::default();
        let mut blocks = Vec::with_capacity(t.blocks.len());
        for block in &t.blocks {
            let (body, hash) = view::block_body(block);
            blocks.push(serde_json::from_str(&body).unwrap_or_default());
            sent.blocks.push(hash);
        }
        sent.changes_key = view::changes_key(t);
        sent.changes = view::changes(t);
        let meta = self.thread_meta(p, i, sent.changes.clone());
        sent.meta = Some(meta.clone());
        self.sent.threads.insert(id, sent);
        Some(view::ThreadSnapshot { seq: self.next_seq(), meta, blocks })
    }

    /// Stop following a thread, once no view does.
    pub fn unwatch(&mut self, id: usize) {
        if let Some(n) = self.watched.get_mut(&id) {
            *n -= 1;
            if *n == 0 {
                self.watched.remove(&id);
                self.sent.threads.remove(&id);
            }
        }
    }
}

/// Serializing the differently typed payloads through one closure.
mod erased {
    pub trait Json {
        fn to_json(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Json for T {
        fn to_json(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap_or_default()
        }
    }
}
