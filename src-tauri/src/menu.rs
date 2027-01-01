//! The menu bar, as the GPUI app had it, plus the standard Edit menu so text
//! editing shortcuts reach the webview. A click sends `menu` with the item's
//! id to the focused window; Word Wrap is flipped here, in settings, too.
use crate::{emit, state::App};
use tauri::{
    AppHandle, Manager, Wry,
    menu::{AboutMetadata, CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
};

/// The menu items the interface acts on, by id.
pub const ACTIONS: &[&str] = &[
    "preferences", "new_thread", "new_window", "add_project", "open_terminal", "open_browser", "save", "close_tab", "show_context", "show_changes", "show_files",
    "toggle_threads", "toggle_side", "word_wrap", "next_tab", "previous_tab",
];

pub const WORD_WRAP: &str = "word_wrap";

pub fn build(app: &AppHandle, word_wrap: bool) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, keys: Option<&str>| MenuItem::with_id(app, id, text, true, keys);
    let commit: String = env!("CHAT_COMMIT").chars().take(7).collect();
    let about = AboutMetadata {
        name: Some("Chat".into()),
        version: Some(env!("CARGO_PKG_VERSION").into()),
        // AppKit shows this in parentheses after the version: the commit built from.
        short_version: Some(commit),
        copyright: Some("A better vibe code IDE, I promise\n© 2026 De-Great Yartey".into()),
        ..Default::default()
    };
    let sep = || PredefinedMenuItem::separator(app);
    let chat = Submenu::with_items(
        app,
        "Chat",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Chat"), Some(about))?,
            &sep()?,
            &item("preferences", "Preferences…", Some("CmdOrCtrl+,"))?,
            &sep()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &sep()?,
            &PredefinedMenuItem::quit(app, Some("Quit Chat"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("new_thread", "New Thread", Some("CmdOrCtrl+N"))?,
            &item("new_window", "New Window", Some("CmdOrCtrl+Shift+N"))?,
            &item("add_project", "Add Project…", Some("CmdOrCtrl+O"))?,
            &item("open_terminal", "Open Terminal", Some("Ctrl+`"))?,
            &item("open_browser", "Open Browser", Some("CmdOrCtrl+Shift+B"))?,
            &sep()?,
            &item("save", "Save", Some("CmdOrCtrl+S"))?,
            &item("close_tab", "Close Tab", Some("CmdOrCtrl+W"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &sep()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("show_context", "Context", Some("CmdOrCtrl+1"))?,
            &item("show_changes", "Changes", Some("CmdOrCtrl+2"))?,
            &item("show_files", "Files", Some("CmdOrCtrl+3"))?,
            &sep()?,
            &item("toggle_threads", "Toggle Threads", Some("CmdOrCtrl+B"))?,
            &item("toggle_side", "Toggle Side Panel", Some("CmdOrCtrl+Alt+B"))?,
            &CheckMenuItem::with_id(app, WORD_WRAP, "Word Wrap", true, word_wrap, None::<&str>)?,
            &sep()?,
            &item("next_tab", "Next Tab", Some("CmdOrCtrl+Shift+]"))?,
            &item("previous_tab", "Previous Tab", Some("CmdOrCtrl+Shift+["))?,
        ],
    )?;
    let window = Submenu::with_items(app, "Window", true, &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::maximize(app, None)?])?;
    Menu::with_items(app, &[&chat, &file, &edit, &view, &window])
}

/// A menu item was picked: tell the focused window, flipping Word Wrap first.
pub fn on_event(handle: &AppHandle, event: MenuEvent) {
    pick(handle, event.id().as_ref(), None);
}

/// Act on the item `id`, telling the focused window, or `window` when given (the debug socket's).
pub fn pick(handle: &AppHandle, id: &str, window: Option<&str>) {
    let id = id.to_string();
    if !ACTIONS.contains(&id.as_str()) {
        return;
    }
    if id == WORD_WRAP
        && let Some(app) = handle.try_state::<App>()
    {
        let wrap = app.with(|c| {
            c.settings.word_wrap = !c.settings.word_wrap;
            let _ = c.settings.save();
            c.settings_changed();
            c.settings.word_wrap
        });
        set_word_wrap(handle, wrap);
    }
    // Windows hold their interface as a child webview: the window's label is the target.
    let focused = handle.windows().into_iter().find(|(_, w)| w.is_focused().unwrap_or(false)).map(|(label, _)| label);
    let target = window.map(str::to_string).or(focused).unwrap_or_else(|| crate::state::MAIN.to_string());
    use tauri::Emitter;
    let _ = handle.emit_to(target, emit::MENU, serde_json::json!({ "action": id }));
}

/// Keep Word Wrap's check in step with the setting.
pub fn set_word_wrap(handle: &AppHandle, wrap: bool) {
    let Some(menu) = handle.menu() else { return };
    let found = menu.items().ok().into_iter().flatten().filter_map(|i| i.as_submenu().cloned()).find_map(|s| s.get(WORD_WRAP));
    if let Some(check) = found.as_ref().and_then(|i| i.as_check_menuitem()) {
        let _ = check.set_checked(wrap);
    }
}
