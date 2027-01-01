//! Pushing state to the interface. The app emits through Tauri; the tests
//! collect what would have gone out. Events carry JSON the interface mirrors
//! in `src/ipc/types.ts`.
use serde_json::Value;

pub trait Emit: Send + Sync + 'static {
    /// To every window.
    fn emit(&self, event: &str, payload: Value);
    /// To one window, by label.
    fn emit_to(&self, window: &str, event: &str, payload: Value);
}

/// The running app's windows.
pub struct Tauri(pub tauri::AppHandle);

impl Emit for Tauri {
    fn emit(&self, event: &str, payload: Value) {
        use tauri::Emitter;
        let _ = self.0.emit(event, payload);
    }
    fn emit_to(&self, window: &str, event: &str, payload: Value) {
        use tauri::Emitter;
        let _ = self.0.emit_to(window, event, payload);
    }
}

/// Event names. Thread and thread-list events are per thread and per
/// project, so a window only hears about what it shows.
pub const PROJECTS: &str = "projects";
pub const SETTINGS: &str = "settings";
pub const LIMITS: &str = "limits";
pub const WORKING: &str = "working";
pub const NOTIFY_CLICKED: &str = "notify_clicked";
pub const MENU: &str = "menu";
pub const OPEN_PATHS: &str = "open_paths";
pub const FILE_CHANGED: &str = "file_changed";
pub const WORKTREE_REPORTED: &str = "worktree_reported";

pub fn threads(project: u64) -> String {
    format!("threads:{project}")
}
pub fn thread(id: usize) -> String {
    format!("thread:{id}")
}
