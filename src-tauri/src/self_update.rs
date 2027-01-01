//! Working on Chat in Chat (ported from the GPUI workspace's self_update.rs):
//! when one of the projects is Chat's own repository, a button on the rail
//! (`src/update/`) builds and installs it, then restarts into the new build.
//!
//! The flow: `update_install` runs `scripts/install-app.sh`; once it's done
//! and no turn is running, `update_restart` goes out, the interface saves its
//! edits and calls `update_relaunch`, which leaves a waiter behind to open the
//! new build and quits.
use crate::{emit::Emit, state::App};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::{Duration, Instant},
};
use tauri::State;

/// The button's state goes out on this.
pub const EVENT: &str = "update";
/// Asks the interface to save its edits and call `update_relaunch`.
pub const RESTART: &str = "update_restart";

/// Chat's own repository, as its `origin` remote names it (SSH or HTTPS).
const ORIGINS: &[&str] = &["github.com:blackmann/chat", "github.com/blackmann/chat"];
/// How often the remote is fetched at most, as the Changes page does.
const FETCH_EVERY: Duration = Duration::from_secs(180);
/// How often the repository is looked at again.
const CHECK_EVERY: u32 = 15;

/// The commit this build was made from, if it was made in a Git checkout.
const BUILT_FROM: &str = env!("CHAT_COMMIT");

/// Whether `folder` is a checkout of Chat itself. Only on the Mac, which the
/// install script builds for.
fn is_own_repo(folder: &Path) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let Ok(out) = Command::new("git").arg("-C").arg(folder).args(["remote", "get-url", "origin"]).stderr(Stdio::null()).output() else { return false };
    if !out.status.success() {
        return false;
    }
    let url = String::from_utf8_lossy(&out.stdout);
    let url = url.trim().trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    ORIGINS.iter().any(|o| url.ends_with(o)) && folder.join("scripts/install-app.sh").is_file()
}

/// Where the install script puts the app, as it decides it.
fn installed_app() -> PathBuf {
    std::env::var_os("CHAT_INSTALL_DIR").map_or_else(|| PathBuf::from("/Applications"), PathBuf::from).join("Chat.app")
}

/// How far Chat's repository has moved past this build: commits checked out
/// since it was made, and commits a fetch found on the remote not yet pulled.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize)]
pub struct Update {
    pub new: usize,
    pub upstream: usize,
}

/// Count the commits `range` covers, if Git can.
fn count(repo: &Path, range: &str) -> Option<usize> {
    let out = Command::new("git").arg("-C").arg(repo).args(["rev-list", "--count", range]).stderr(Stdio::null()).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().parse().ok()).flatten()
}

/// Where `repo` stands against this build.
fn update_in(repo: &Path) -> Update {
    let upstream = count(repo, "HEAD..@{u}").unwrap_or(0);
    if BUILT_FROM.is_empty() {
        return Update { new: 0, upstream };
    }
    let head = Command::new("git").arg("-C").arg(repo).args(["rev-parse", "HEAD"]).output().ok();
    let head = head.filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string());
    let new = match head {
        Some(head) if head == BUILT_FROM => 0,
        // A commit this checkout doesn't have (built elsewhere, or rebased
        // away) still differs: one new build to install.
        Some(_) => count(repo, &format!("{BUILT_FROM}..HEAD")).filter(|n| *n > 0).unwrap_or(1),
        None => 0,
    };
    Update { new, upstream }
}

/// The script's output, cut to its last lines: errors come at the end.
fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.trim_end().lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// What the rail's button shows. No `repo`, no button.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct UpdateView {
    pub repo: Option<PathBuf>,
    #[serde(flatten)]
    pub update: Update,
    pub installing: bool,
    /// Installed, restarting once the last turn ends.
    pub restart_pending: bool,
}

/// What came of asking to install.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Installed {
    /// Built and installed; `update_restart` has gone out.
    Restarting,
    /// Built and installed; restarting once the last turn ends.
    Waiting,
    /// A build is already running.
    Busy,
    /// No repository to build from.
    Nothing,
}

#[derive(Clone)]
pub struct SelfUpdate(Arc<Shared>);

struct Shared {
    app: App,
    emit: Arc<dyn Emit>,
    state: Mutex<UpState>,
}

#[derive(Default)]
struct UpState {
    repo: Option<PathBuf>,
    /// The project folders last looked through for the repository.
    looked: Option<Vec<PathBuf>>,
    update: Update,
    checking: bool,
    installing: bool,
    restart_pending: bool,
    fetched: Option<Instant>,
    shown: Option<UpdateView>,
}

impl SelfUpdate {
    /// Start looking for Chat's repository among the projects, now and then.
    pub fn new(app: App, emit: Arc<dyn Emit>) -> SelfUpdate {
        let me = SelfUpdate(Arc::new(Shared { app, emit, state: Mutex::default() }));
        let weak = Arc::downgrade(&me.0);
        me.0.app.0.rt.spawn(Self::watch(weak));
        me
    }

    fn lock(&self) -> MutexGuard<'_, UpState> {
        self.0.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Every second: restart once idle when an install waits on turns; every
    /// `CHECK_EVERY`, look again at where the repository stands.
    async fn watch(weak: Weak<Shared>) {
        let mut n = 0;
        loop {
            let Some(me) = weak.upgrade().map(SelfUpdate) else { return };
            if n % CHECK_EVERY == 0 {
                me.check().await;
            }
            if me.lock().restart_pending && !me.any_busy() {
                me.lock().restart_pending = false;
                me.0.emit.emit(RESTART, serde_json::Value::Null);
                me.publish();
            }
            drop(me);
            n += 1;
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    fn any_busy(&self) -> bool {
        self.0.app.with(|c| c.projects.iter().flat_map(|p| &p.threads).any(|t| t.state.busy()))
    }

    /// Find the repository when the projects' folders changed, then work out
    /// how far it has moved past this build, fetching first when that's due.
    pub async fn check(&self) {
        let folders: Vec<PathBuf> = self.0.app.with(|c| c.projects.iter().filter_map(|p| p.path.clone()).collect());
        let (look, fetch, repo) = {
            let mut st = self.lock();
            if st.checking {
                return;
            }
            st.checking = true;
            let look = st.looked.as_ref() != Some(&folders);
            let active = self.0.app.with(|c| c.windows.values().any(|w| w.active));
            let fetch = active && st.fetched.is_none_or(|at| at.elapsed() >= FETCH_EVERY);
            (look, fetch, st.repo.clone())
        };
        let found = tokio::task::spawn_blocking(move || {
            let repo = if look { folders.iter().find(|f| is_own_repo(f)).cloned() } else { repo };
            let update = repo.as_deref().map(|repo| {
                if fetch {
                    let _ = chat_core::git::fetch_quietly(repo);
                }
                update_in(repo)
            });
            (folders, repo, update)
        })
        .await;
        {
            let mut st = self.lock();
            st.checking = false;
            let Ok((folders, repo, update)) = found else { return };
            if fetch && repo.is_some() {
                st.fetched = Some(Instant::now());
            }
            st.looked = Some(folders);
            st.repo = repo;
            st.update = update.unwrap_or_default();
        }
        self.publish();
    }

    pub fn view(&self) -> UpdateView {
        let st = self.lock();
        UpdateView { repo: st.repo.clone(), update: st.update, installing: st.installing, restart_pending: st.restart_pending }
    }

    fn publish(&self) {
        let view = self.view();
        {
            let mut st = self.lock();
            if st.shown.as_ref() == Some(&view) {
                return;
            }
            st.shown = Some(view.clone());
        }
        self.0.emit.emit(EVENT, serde_json::to_value(&view).unwrap_or_default());
    }

    /// Build and install Chat from its repository, then restart into it: at
    /// once when no turn is running, else when the last one ends. `Err` is
    /// the end of the script's output.
    pub async fn install(&self) -> Result<Installed, String> {
        let repo = {
            let mut st = self.lock();
            let Some(repo) = st.repo.clone() else { return Ok(Installed::Nothing) };
            if st.installing {
                return Ok(Installed::Busy);
            }
            // A build already waiting on turns: a second click stops waiting.
            if st.restart_pending {
                st.restart_pending = false;
                drop(st);
                self.0.emit.emit(RESTART, serde_json::Value::Null);
                self.publish();
                return Ok(Installed::Restarting);
            }
            st.installing = true;
            repo
        };
        self.publish();
        let built = tokio::task::spawn_blocking(move || {
            let mut cmd = Command::new(repo.join("scripts/install-app.sh"));
            cmd.current_dir(&repo).stdin(Stdio::null());
            // pnpm and cargo live on the shell's PATH, not the bare one an app from the Dock starts with.
            if let Some(path) = chat_core::agent::shell_path() {
                cmd.env("PATH", path);
            }
            // A quick build (no LTO, incremental), unless the environment asks for another.
            if std::env::var_os("CHAT_BUILD_MODE").is_none() {
                cmd.env("CHAT_BUILD_MODE", "fast");
            }
            match cmd.output() {
                Ok(out) if out.status.success() => Ok(()),
                Ok(out) => Err(tail(&format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)), 6)),
                Err(e) => Err(e.to_string()),
            }
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        self.lock().installing = false;
        let out = match built {
            Err(e) => Err(e),
            // Restarting would cut short the turns still running: wait for the last one.
            Ok(()) if self.any_busy() => {
                self.lock().restart_pending = true;
                Ok(Installed::Waiting)
            }
            Ok(()) => {
                self.0.emit.emit(RESTART, serde_json::Value::Null);
                Ok(Installed::Restarting)
            }
        };
        self.publish();
        out
    }
}

/// Leave a waiter to open the installed build once this one has gone.
/// Quitting stops what the app started: not this.
pub fn leave_relauncher() -> Result<(), String> {
    let script = "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; open \"$2\"";
    let waiting = Command::new("sh")
        .args(["-c", script, "sh", &std::process::id().to_string()])
        .arg(installed_app())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    chat_core::reap::spare(waiting.id());
    Ok(())
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn update_view(update: State<'_, SelfUpdate>) -> UpdateView {
    update.view()
}

/// Look again now (the window came forward, say).
#[tauri::command]
pub async fn update_check(update: State<'_, SelfUpdate>) -> Result<(), String> {
    update.inner().clone().check().await;
    Ok(())
}

#[tauri::command]
pub async fn update_install(update: State<'_, SelfUpdate>) -> Result<Installed, String> {
    update.inner().clone().install().await
}

/// The interface saved its edits: open the new build once this one quits, and quit.
#[tauri::command]
pub fn update_relaunch(handle: tauri::AppHandle) -> Result<(), String> {
    leave_relauncher()?;
    handle.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::tail;

    #[test]
    fn keeps_the_last_lines() {
        assert_eq!(tail("a\nb\nc\nd\n", 2), "c\nd");
        assert_eq!(tail("only", 6), "only");
    }
}
