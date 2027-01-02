//! The commands the interface calls, each a thin wrapper over the state. Their
//! TypeScript wrappers are in `src/ipc/commands.ts`; names are snake_case on
//! both sides, arguments camelCase in TypeScript as Tauri maps them.
use crate::{
    compose::Draft,
    files,
    search,
    state::{App, Core, MAIN},
    view::{AgentLimits, ProjectView, ThreadSnapshot, ThreadSummary, WorkingEntry},
};
use chat_core::{
    model::{ProjectId, Retry},
    settings::{SavedTabs, Settings},
};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf};
use tauri::{State, Window};

type Res<T> = Result<T, String>;

/// Something opened with the app: a folder (now a project) or a file.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Opened {
    Project { project: ProjectId },
    File { path: PathBuf },
}

/// A thread's place: its project and in-memory id.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct ThreadPlace {
    pub project: ProjectId,
    pub thread: usize,
}

/// What a window needs to draw its first frame.
#[derive(Clone, Debug, Serialize)]
pub struct Bootstrap {
    pub settings: Settings,
    pub projects: Vec<ProjectView>,
    pub limits: Vec<AgentLimits>,
    pub working: Vec<WorkingEntry>,
    /// Where to open: the main window's last place, else the first project.
    pub place: Option<ThreadPlace>,
    /// Folders and files opened with the app before the window was up.
    pub opened: Vec<Opened>,
    /// Agents are offered Chat's own tools (the socket is listening).
    pub tools: bool,
    pub version: &'static str,
    pub commit: &'static str,
}

impl Core {
    /// Where the main window opens: where the app was last; failing that, on
    /// the first real project when there is one, on its latest thread.
    pub fn initial_place(&mut self, window: &str) -> Option<ThreadPlace> {
        let last = self.settings.last_open.clone();
        let p = last.as_ref().and_then(|l| self.projects.iter().position(|p| p.key() == l.project)).unwrap_or(self.projects.len().min(2) - 1);
        let project = self.projects.get(p)?.id;
        let resumed = last.and_then(|l| l.thread).and_then(|row| self.projects[p].threads.iter().find(|t| t.stored == Some(row)).map(|t| t.id));
        let thread = match resumed {
            Some(id) => {
                self.show_thread(window, id);
                id
            }
            None => self.open_project(window, project)?,
        };
        Some(ThreadPlace { project, thread })
    }

    pub fn bootstrap(&mut self, window: &str) -> Bootstrap {
        let place = match self.windows.get(window).and_then(|w| Some(ThreadPlace { project: w.project?, thread: w.thread? })) {
            Some(place) => Some(place),
            None if window == MAIN => self.initial_place(window),
            None => None,
        };
        Bootstrap {
            settings: self.settings.clone(),
            projects: self.project_views(),
            limits: self.limit_views(),
            working: self.working(),
            place,
            opened: std::mem::take(&mut self.pending_opens),
            tools: chat_core::worktree_tool::socket().is_some(),
            version: env!("CARGO_PKG_VERSION"),
            commit: env!("CHAT_COMMIT"),
        }
    }

    /// Where the thread saved as `row` is, for a `chat://thread/<row>` link.
    pub fn thread_place(&self, row: i64) -> Option<ThreadPlace> {
        let (p, i) = self.thread_by_row_anywhere(row)?;
        Some(ThreadPlace { project: self.projects[p].id, thread: self.projects[p].threads[i].id })
    }

    /// Change settings by the keys in `patch`, as the preferences do. The
    /// rail and the place are the app's to keep, so they're left alone.
    pub fn update_settings(&mut self, patch: serde_json::Value) -> Res<()> {
        let mut now = serde_json::to_value(&self.settings).map_err(|e| e.to_string())?;
        let (Some(now_map), serde_json::Value::Object(patch)) = (now.as_object_mut(), patch) else { return Err("Settings are an object.".into()) };
        for (key, value) in patch {
            if !matches!(key.as_str(), "projects" | "last_open" | "project_tabs" | "window") {
                now_map.insert(key, value);
            }
        }
        let mut settings: Settings = serde_json::from_value(now).map_err(|e| e.to_string())?;
        if settings.agents.is_empty() {
            settings.agents = chat_core::agent::AgentSpec::defaults();
        }
        settings.agent = settings.agent.min(settings.agents.len() - 1);
        self.settings = settings;
        self.settings.save().map_err(|e| e.to_string())?;
        self.settings_changed();
        self.projects_changed();
        Ok(())
    }

    /// Note a project's tabs, to open again on the next launch.
    pub fn set_project_tabs(&mut self, key: String, tabs: SavedTabs) {
        // The chat alone is how a project starts: nothing to keep.
        let worth_keeping = tabs.tabs.iter().any(|t| t.kind != chat_core::settings::SavedTabKind::Chat);
        let before = self.settings.project_tabs.get(&key);
        if (worth_keeping && before == Some(&tabs)) || (!worth_keeping && before.is_none()) {
            return;
        }
        if worth_keeping {
            self.settings.project_tabs.insert(key, tabs);
        } else {
            self.settings.project_tabs.remove(&key);
        }
        self.save_settings_soon();
    }
}

// ── Startup and places ─────────────────────────────────────────────────────

#[tauri::command]
pub fn bootstrap(app: State<'_, App>, window: Window) -> Bootstrap {
    app.with(|c| c.bootstrap(window.label()))
}

#[tauri::command]
pub fn projects(app: State<'_, App>) -> Vec<ProjectView> {
    app.with(|c| c.project_views())
}

#[tauri::command]
pub fn threads(app: State<'_, App>, project: ProjectId) -> Res<Vec<ThreadSummary>> {
    app.with(|c| c.project_index(project).map(|p| c.thread_summaries(p)).ok_or_else(|| "No such project.".into()))
}

/// Show `project` in the calling window; says which thread to show.
#[tauri::command]
pub fn open_project(app: State<'_, App>, window: Window, project: ProjectId) -> Res<usize> {
    app.with(|c| c.open_project(window.label(), project)).ok_or_else(|| "No such project.".into())
}

#[tauri::command]
pub fn new_thread(app: State<'_, App>, popouts: State<'_, crate::popouts::Popouts>, project: ProjectId) -> Res<usize> {
    let held = popouts.threads();
    app.with(|c| c.start_thread_beside(project, &held)).ok_or_else(|| "No such project.".into())
}

#[tauri::command]
pub fn show_thread(app: State<'_, App>, window: Window, thread: usize) {
    app.with(|c| c.show_thread(window.label(), thread))
}

#[tauri::command]
pub fn watch_thread(app: State<'_, App>, thread: usize) -> Res<ThreadSnapshot> {
    watch(&app, thread)
}

/// Follow a thread: its snapshot now, patches after. Another view already
/// following it gets what's pending first, so it misses nothing.
pub fn watch(app: &App, thread: usize) -> Res<ThreadSnapshot> {
    let (pending, snapshot) = app.with(|c| {
        let pending = c.watched.contains_key(&thread).then(|| c.thread_patch(thread)).flatten();
        let snapshot = c.snapshot(thread);
        if snapshot.is_some() {
            *c.watched.entry(thread).or_default() += 1;
            c.load_blocks_soon(thread);
        }
        (pending, snapshot)
    });
    if let Some(patch) = pending {
        app.0.emit.emit(&crate::emit::thread(thread), serde_json::to_value(patch).unwrap_or_default());
    }
    snapshot.ok_or_else(|| "No such thread.".into())
}

#[tauri::command]
pub fn unwatch_thread(app: State<'_, App>, thread: usize) {
    app.with(|c| c.unwatch(thread))
}

#[tauri::command]
pub fn thread_place(app: State<'_, App>, row: i64) -> Option<ThreadPlace> {
    app.with(|c| c.thread_place(row))
}

// ── Turns ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn send_message(app: State<'_, App>, thread: usize, draft: Draft) -> Res<()> {
    app.with(|c| c.send(thread, &draft))
}

#[tauri::command]
pub fn retry_turn(app: State<'_, App>, thread: usize, how: Retry) {
    app.with(|c| c.retry(thread, how))
}

#[tauri::command]
pub fn stop_turn(app: State<'_, App>, thread: usize) {
    app.with(|c| c.stop(thread))
}

#[tauri::command]
pub fn answer_permission(app: State<'_, App>, thread: usize, request: u64, answer: Option<String>) {
    app.with(|c| c.answer(thread, request, answer))
}

#[tauri::command]
pub fn ask_pick(app: State<'_, App>, thread: usize, ask: u64, field: String, value: String) {
    app.with(|c| c.ask_pick(thread, ask, &field, &value))
}

#[tauri::command]
pub fn ask_reply(app: State<'_, App>, thread: usize, ask: u64, typed: HashMap<String, String>, skip: bool) -> Res<()> {
    app.with(|c| c.ask_reply(thread, ask, &typed, skip))
}

#[tauri::command]
pub fn set_agent(app: State<'_, App>, thread: usize, agent: usize) {
    app.with(|c| c.set_agent(thread, agent))
}

#[tauri::command]
pub fn set_setting(app: State<'_, App>, thread: usize, setting: String, choice: String) {
    app.with(|c| c.set_setting(thread, setting, choice))
}

/// The text before a thread's first edit of `path` and after its last.
#[tauri::command]
pub fn change_sides(app: State<'_, App>, thread: usize, path: PathBuf) -> Option<(Option<String>, String)> {
    app.with(|c| c.change_sides(thread, &path))
}

/// Threads of `project` whose messages hold `query`, grouped by thread.
#[tauri::command]
pub async fn search_threads(app: State<'_, App>, project: ProjectId, query: String) -> Res<Vec<search::Found>> {
    run_search(&app, project, query).await
}

pub async fn run_search(app: &App, project: ProjectId, query: String) -> Res<Vec<search::Found>> {
    let query = query.trim().to_string();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    // Threads read in are searched as they are, saved or not; the rest through the database's index.
    let (mut docs, db, ids) = app.with(|c| {
        let p = c.project_index(project).ok_or("No such project.")?;
        let p = &c.projects[p];
        let docs: Vec<search::Doc> = p.threads.iter().filter(|t| !t.unloaded).map(search::doc).collect();
        let ids: HashMap<i64, usize> = p.threads.iter().filter(|t| t.unloaded).filter_map(|t| Some((t.stored?, t.id))).collect();
        let db = c.store.as_ref().map(|st| (st.path().to_path_buf(), chat_core::store::search_key(p)));
        Ok::<_, String>((docs, db, ids))
    })?;
    let hits = tokio::task::spawn_blocking(move || {
        if let Some((path, key)) = db {
            let rows = chat_core::store::search(&path, &key, &query).unwrap_or_else(|e| {
                eprintln!("chat: couldn't search threads: {e}");
                Vec::new()
            });
            let mut by_thread: Vec<(usize, Vec<(usize, String)>)> = Vec::new();
            for (stored, seq, text) in rows {
                let Some(&id) = ids.get(&stored) else { continue };
                match by_thread.last_mut() {
                    Some((last, texts)) if *last == id => texts.push((seq, text)),
                    _ => by_thread.push((id, vec![(seq, text)])),
                }
            }
            docs.extend(by_thread.into_iter().map(|(id, texts)| search::doc_from(id, texts)));
        }
        search::run(&docs, &query)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(hits.into_iter().map(search::Found::from).collect())
}

// ── Projects ───────────────────────────────────────────────────────────────

#[tauri::command]
pub fn add_project(app: State<'_, App>, folders: Vec<PathBuf>, name: Option<String>) -> Res<ProjectId> {
    app.with(|c| c.add_project(folders, name.as_deref().unwrap_or_default()))
}

#[tauri::command]
pub fn open_folder(app: State<'_, App>, path: PathBuf) -> Option<ProjectId> {
    app.with(|c| c.open_folder(path))
}

#[tauri::command]
pub fn remove_project(app: State<'_, App>, project: ProjectId) {
    app.with(|c| c.remove_project(project))
}

#[tauri::command]
pub fn move_project(app: State<'_, App>, project: ProjectId, to: usize) {
    app.with(|c| c.move_project(project, to))
}

#[tauri::command]
pub fn rename_project(app: State<'_, App>, project: ProjectId, name: String) {
    app.with(|c| c.rename_project(project, &name))
}

#[tauri::command]
pub fn add_folders(app: State<'_, App>, project: ProjectId, folders: Vec<PathBuf>) {
    app.with(|c| c.add_folders(project, folders))
}

#[tauri::command]
pub fn remove_folder(app: State<'_, App>, project: ProjectId, folder: PathBuf) {
    app.with(|c| c.remove_folder(project, &folder))
}

#[tauri::command]
pub fn set_project_icon(app: State<'_, App>, project: ProjectId, icon: Option<PathBuf>) {
    app.with(|c| c.set_project_icon(project, icon))
}

#[tauri::command]
pub async fn icon_suggestions(app: State<'_, App>, project: ProjectId) -> Res<Vec<chat_core::project_icon::Suggestion>> {
    let roots = app.with(|c| c.projects.iter().find(|p| p.id == project).map(|p| p.roots())).ok_or("No such project.")?;
    tokio::task::spawn_blocking(move || chat_core::project_icon::suggest(&roots)).await.map_err(|e| e.to_string())
}

/// How many days a project's card counts, and how many commits it lists.
const GLANCE_DAYS: usize = 14;
const GLANCE_COMMITS: usize = 5;

/// A project at a glance, for its card on the rail.
#[derive(Debug, Serialize)]
pub struct ProjectGlance {
    /// Turns started each day, oldest first, today last.
    days: Vec<u32>,
    /// The latest across its folders, newest first.
    commits: Vec<GlanceCommit>,
}
#[derive(Debug, Serialize)]
pub struct GlanceCommit {
    sha: String,
    subject: String,
    /// Seconds since the epoch.
    time: i64,
}

#[tauri::command]
pub async fn project_glance(app: State<'_, App>, project: ProjectId) -> Res<ProjectGlance> {
    let (key, roots, db) = app
        .with(|c| {
            let p = c.projects.iter().find(|p| p.id == project)?;
            Some((p.key(), p.roots(), c.store.as_ref().map(|s| s.path().to_path_buf())))
        })
        .ok_or("No such project.")?;
    tokio::task::spawn_blocking(move || {
        let days = match db {
            Some(db) => chat_core::store::turns_by_day(&db, &key, GLANCE_DAYS).map_err(|e| format!("Couldn't read usage: {e}"))?,
            None => vec![0; GLANCE_DAYS],
        };
        Ok(ProjectGlance { days, commits: latest_commits(&roots) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What's checked out in each folder, its latest commits together. A folder
/// that isn't a repository has none, and two in one repository count once.
fn latest_commits(roots: &[PathBuf]) -> Vec<GlanceCommit> {
    let mut seen = std::collections::HashSet::new();
    let mut commits: Vec<GlanceCommit> = roots
        .iter()
        .flat_map(|root| chat_core::git::log(root, GLANCE_COMMITS, Some("HEAD")).unwrap_or_default())
        .filter(|c| seen.insert(c.sha.clone()))
        .map(|c| GlanceCommit { sha: c.sha, subject: c.subject, time: c.time })
        .collect();
    // Stable, so commits made in the same second keep their order.
    commits.sort_by_key(|c| std::cmp::Reverse(c.time));
    commits.truncate(GLANCE_COMMITS);
    commits
}

#[tauri::command]
pub fn instruction_files(app: State<'_, App>, project: ProjectId) -> Vec<(PathBuf, &'static str)> {
    app.with(|c| c.instruction_files(project))
}

// ── Settings, limits, busy threads ─────────────────────────────────────────

#[tauri::command]
pub fn get_settings(app: State<'_, App>) -> Settings {
    app.with(|c| c.settings.clone())
}

#[tauri::command]
pub fn update_settings(app: State<'_, App>, handle: tauri::AppHandle, patch: serde_json::Value) -> Res<()> {
    let wrap = app.with(|c| c.update_settings(patch).map(|_| c.settings.word_wrap))?;
    crate::menu::set_word_wrap(&handle, wrap);
    Ok(())
}

#[tauri::command]
pub fn set_project_tabs(app: State<'_, App>, key: String, tabs: SavedTabs) {
    app.with(|c| c.set_project_tabs(key, tabs))
}

#[tauri::command]
pub fn limits(app: State<'_, App>) -> Vec<AgentLimits> {
    app.with(|c| c.limit_views())
}

#[tauri::command]
pub fn working(app: State<'_, App>) -> Vec<WorkingEntry> {
    app.with(|c| c.working())
}

// ── Files ──────────────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_dir(dir: PathBuf, ignored: bool) -> Vec<files::Entry> {
    tokio::task::spawn_blocking(move || files::list(&dir, ignored)).await.unwrap_or_default()
}

#[tauri::command]
pub async fn read_file(path: PathBuf) -> files::FileRead {
    tokio::task::spawn_blocking(move || files::read(&path)).await.unwrap_or_else(|e| files::FileRead::Missing { error: e.to_string() })
}

#[tauri::command]
pub fn write_file(path: PathBuf, text: String) -> Res<()> {
    files::write(&path, &text)
}

#[tauri::command]
pub fn create_path(dir: PathBuf, name: String, folder: bool) -> Res<PathBuf> {
    files::create(&dir, &name, folder)
}

#[tauri::command]
pub fn move_path(path: PathBuf, dir: PathBuf) -> Res<PathBuf> {
    files::move_into(&path, &dir)
}

#[tauri::command]
pub fn rename_path(path: PathBuf, name: String) -> Res<PathBuf> {
    files::rename(&path, &name)
}

/// Copy files dropped from outside into `dir`: where each landed, or why it didn't.
#[tauri::command]
pub async fn copy_into(paths: Vec<PathBuf>, dir: PathBuf) -> Vec<Result<PathBuf, String>> {
    tokio::task::spawn_blocking(move || files::copy_into(&paths, &dir)).await.unwrap_or_default()
}

#[tauri::command]
pub fn trash_path(path: PathBuf) -> Res<()> {
    chat_core::trash::trash(&path)
}

#[tauri::command]
pub fn reveal_path(path: PathBuf) -> Res<()> {
    files::reveal(&path)
}

#[derive(Serialize)]
pub struct EditorsView {
    pub list: Vec<chat_core::editors::Editor>,
    /// Finder's icon, for Reveal.
    pub finder: Option<PathBuf>,
}

/// Other apps a file can be opened in.
#[tauri::command]
pub async fn editors() -> EditorsView {
    let found = tokio::task::spawn_blocking(chat_core::editors::load).await.unwrap_or_default();
    EditorsView { list: found.list, finder: found.finder }
}

#[tauri::command]
pub fn open_with(app_path: PathBuf, path: PathBuf) {
    chat_core::editors::open(&app_path, &path)
}

#[tauri::command]
pub fn watch_file(app: State<'_, App>, path: PathBuf) {
    app.0.files.watch(&path)
}

#[tauri::command]
pub fn unwatch_file(app: State<'_, App>, path: PathBuf) {
    app.0.files.unwatch(&path)
}

// ── Windows ────────────────────────────────────────────────────────────────

/// Another main window, beside the first.
#[tauri::command]
pub fn open_window(handle: tauri::AppHandle) -> Res<String> {
    crate::window::open_another(&handle).map(|w| w.label().to_string()).map_err(|e| e.to_string())
}
