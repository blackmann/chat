//! Windows of their own (src/app/detached.tsx), as detached.rs's popouts:
//! each holds a strip of tabs, files and threads. Each window keeps its own
//! list and reports it here, so that opening something already out brings
//! its window forward instead of another, and a tab moving between windows
//! leaves the one it was in.
use crate::state::{App, MAIN};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Emitter, LogicalPosition, Manager, State, Window};

/// What a window's tab holds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PopTab {
    File { path: PathBuf },
    /// A thread, by its id while the app runs.
    Thread { thread: usize },
}

/// Events to one window: show this tab (adding it if it isn't there), and
/// let go of this tab (it went elsewhere).
pub const ADD: &str = "popout_add";
pub const TAKE: &str = "popout_take";
/// To the main window: show this tab there again.
pub const ATTACH: &str = "popout_attach";
/// To the main window: everything windows of their own hold now, so opening
/// one of those there brings its window forward instead.
pub const HELD: &str = "popouts";
/// To the main window: something a window of its own asks to open there.
pub const OPEN: &str = "popout_open";

/// Which window holds which tabs, by window label.
#[derive(Default)]
pub struct Popouts(Mutex<HashMap<String, Vec<PopTab>>>);

impl Popouts {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Vec<PopTab>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The window holding `tab`.
    fn holder(&self, tab: &PopTab) -> Option<String> {
        self.lock().iter().find(|(_, tabs)| tabs.contains(tab)).map(|(label, _)| label.clone())
    }

    /// Take `tab` out of `label`'s list, telling that window.
    fn take(&self, handle: &AppHandle, label: &str, tab: &PopTab) {
        if let Some(tabs) = self.lock().get_mut(label) {
            tabs.retain(|t| t != tab);
        }
        let _ = handle.emit_to(label, TAKE, tab);
        self.tell(handle);
    }

    /// The threads windows of their own hold.
    pub fn threads(&self) -> Vec<usize> {
        self.lock().values().flatten().filter_map(|t| if let PopTab::Thread { thread } = t { Some(*thread) } else { None }).collect()
    }

    /// A window closed: nothing's in it anymore.
    pub fn forget(&self, handle: &AppHandle, label: &str) {
        self.lock().remove(label);
        self.tell(handle);
    }

    /// Tell the main window what's held now.
    fn tell(&self, handle: &AppHandle) {
        let held: Vec<PopTab> = self.lock().values().flatten().cloned().collect();
        let _ = handle.emit_to(MAIN, HELD, &held);
    }
}

fn raise(handle: &AppHandle, label: &str) {
    if crate::window::quiet() {
        return;
    }
    crate::window::raise(handle, label);
}

/// Show `tab` in a window: the one already holding it, or else `into` (a
/// window's label), or else a new window, its title bar under the screen
/// point `at` when given (a tab torn off there). Says which window.
#[tauri::command]
pub fn popout_show(handle: AppHandle, popouts: State<'_, Popouts>, tab: PopTab, into: Option<String>, at: Option<(f64, f64)>) -> Result<String, String> {
    if let PopTab::File { path } = &tab
        && !path.is_file()
    {
        return Err(format!("{} isn't a file.", path.display()));
    }
    let mut into = into.filter(|label| handle.get_window(label).is_some());
    // Let go over another of Chat's windows, it goes there, as a file from Finder would.
    if into.is_none()
        && let Some(label) = at.and_then(|at| window_at(&handle, at))
    {
        if !label.starts_with(DETACHED) {
            let _ = handle.emit_to(label.as_str(), ATTACH, &tab);
            raise(&handle, &label);
            return Ok(label);
        }
        into = Some(label);
    }
    if let Some(holder) = popouts.holder(&tab) {
        if into.as_ref().is_none_or(|into| *into == holder) {
            let _ = handle.emit_to(holder.as_str(), ADD, &tab);
            raise(&handle, &holder);
            return Ok(holder);
        }
        popouts.take(&handle, &holder, &tab);
    }
    if let Some(into) = into {
        popouts.lock().entry(into.clone()).or_default().push(tab.clone());
        popouts.tell(&handle);
        let _ = handle.emit_to(into.as_str(), ADD, &tab);
        raise(&handle, &into);
        return Ok(into);
    }
    let (key, value) = match &tab {
        PopTab::File { path } => ("file", path.to_string_lossy().into_owned()),
        PopTab::Thread { thread } => ("thread", thread.to_string()),
    };
    let window = crate::window::open_detached(&handle, &[(key, value.as_str())]).map_err(|e| e.to_string())?;
    // Under the pointer, by its title bar, as the old window was placed.
    if let Some((x, y)) = at {
        let _ = window.set_position(LogicalPosition::new(x - 80., y - 16.));
    }
    let label = window.label().to_string();
    popouts.lock().insert(label.clone(), vec![tab]);
    popouts.tell(&handle);
    Ok(label)
}

const DETACHED: &str = "detached";

/// The window of Chat's (not Settings) under the screen point `at`, in
/// logical points: the frontmost of those there.
fn window_at(handle: &AppHandle, at: (f64, f64)) -> Option<String> {
    let under = handle.windows().into_iter().filter_map(|(label, window)| {
        if label == crate::prefs_window::LABEL || !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
            return None;
        }
        let scale = window.scale_factor().ok()?;
        let (place, size) = (window.outer_position().ok()?.to_logical::<f64>(scale), window.outer_size().ok()?.to_logical::<f64>(scale));
        let inside = at.0 >= place.x && at.0 < place.x + size.width && at.1 >= place.y && at.1 < place.y + size.height;
        inside.then(|| (depth(&window), label))
    });
    under.min().map(|(_, label)| label)
}

/// How far back a window is among the app's (0 the frontmost), as AppKit orders them.
#[cfg(target_os = "macos")]
fn depth(window: &Window) -> isize {
    // AppKit answers on the main thread only, where plain commands run.
    if objc2::MainThreadMarker::new().is_none() {
        return isize::MAX;
    }
    let Ok(ns) = window.ns_window() else { return isize::MAX };
    let ns = ns as *mut objc2::runtime::AnyObject;
    unsafe { objc2::msg_send![ns, orderedIndex] }
}

#[cfg(not(target_os = "macos"))]
fn depth(_: &Window) -> isize {
    0
}

/// A window says what it holds now.
#[tauri::command]
pub fn popout_tabs(handle: AppHandle, window: Window, popouts: State<'_, Popouts>, tabs: Vec<PopTab>) {
    popouts.lock().insert(window.label().to_string(), tabs);
    popouts.tell(&handle);
}

/// Everything windows of their own hold (the main window asks as it starts).
#[tauri::command]
pub fn popouts_held(popouts: State<'_, Popouts>) -> Vec<PopTab> {
    popouts.lock().values().flatten().cloned().collect()
}

/// Something opened from a window of its own (a link in its thread, a jump)
/// lands in the main window's tabs, so that comes forward (workspace.rs's open).
#[tauri::command]
pub fn popout_open(handle: AppHandle, what: serde_json::Value) {
    let _ = handle.emit_to(MAIN, OPEN, what);
    raise(&handle, MAIN);
}

/// Back into the main window, out of the window asking (which drops it itself).
#[tauri::command]
pub fn popout_attach(handle: AppHandle, window: Window, popouts: State<'_, Popouts>, tab: PopTab) {
    if let Some(tabs) = popouts.lock().get_mut(window.label()) {
        tabs.retain(|t| *t != tab);
    }
    // Before it's asked to open there: the main window opens what nothing holds.
    popouts.tell(&handle);
    let _ = handle.emit_to(MAIN, ATTACH, &tab);
    raise(&handle, MAIN);
}

/// `tab` is taken up by the main window (a file dropped on its strip): the
/// window holding it lets go. Says whether one did.
#[tauri::command]
pub fn popout_release(handle: AppHandle, popouts: State<'_, Popouts>, tab: PopTab) -> bool {
    let Some(holder) = popouts.holder(&tab) else { return false };
    popouts.take(&handle, &holder, &tab);
    true
}

/// A new thread for a window of its own: in `project`, else the one the main
/// window shows, else the first.
#[tauri::command]
pub fn fresh_thread(app: State<'_, App>, project: Option<u64>) -> Result<usize, String> {
    app.with(|c| {
        let project = project.or_else(|| c.main_project()).or_else(|| c.projects.first().map(|p| p.id))?;
        c.fresh_thread(project)
    })
    .ok_or_else(|| "There's no project to start a thread in.".into())
}

/// Quit Chat (the launcher's Quit); on the way out everything's saved (RunEvent::Exit).
#[tauri::command]
pub fn quit_app(handle: AppHandle) {
    handle.exit(0);
}
