//! The settings window (preferences.rs's `open_prefs`): one of its own, the
//! sidebar and the page side by side under a transparent title bar, opened
//! or brought forward by ⌘ ,. Its interface is `?window=settings`; its label is the capabilities' "settings".
use crate::{emit, state::App};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

pub const LABEL: &str = "settings";
/// The sidebar, the page and the room around it, as the GPUI window was sized.
const SIDEBAR: f64 = 212.;
const PAGE: f64 = 598.;
const MARGIN: f64 = 24.;
const RIM: f64 = 6.;

/// Open the window, or bring it forward if it's open.
pub fn open(app: &AppHandle) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) {
        if crate::window::quiet() {
            return Ok(());
        }
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus();
    }
    let url = WebviewUrl::App("index.html?window=settings".into());
    let builder = WebviewWindowBuilder::new(app, LABEL, url)
        .title("Settings")
        .inner_size(SIDEBAR + PAGE + MARGIN * 2. + RIM, 700.)
        .min_inner_size(SIDEBAR + 560., 360.)
        .minimizable(false)
        .focused(!crate::window::quiet())
        .visible(!crate::window::headless())
        .center();
    // The sidebar reaches up beside the traffic lights, as in the main window.
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    let window = builder.build()?;
    if crate::window::headless() {
        crate::layers::draw_unseen(window.as_ref());
        crate::window::order_in_unseen(&window.as_ref().window())?;
    }
    Ok(())
}

// Async: making a window from a synchronous command hangs on Windows.
#[tauri::command(async)]
pub fn open_preferences(handle: AppHandle) -> Result<(), String> {
    open(&handle).map_err(|e| format!("Couldn't open settings: {e}"))
}

/// Open settings.json itself in a tab of the main window, for what has no
/// control in the window, and bring that window forward; settings stay open behind it.
#[tauri::command]
pub fn edit_settings_file(app: State<'_, App>, handle: AppHandle) -> Result<(), String> {
    let path = chat_core::settings::dir().map(|d| d.join("settings.json")).ok_or("There's no settings folder.")?;
    if !path.exists() {
        app.with(|c| c.settings.save()).map_err(|e| e.to_string())?;
    }
    crate::window::raise(&handle, crate::state::MAIN);
    let _ = handle.emit_to(crate::state::MAIN, emit::OPEN_PATHS, serde_json::json!([{ "kind": "tab", "path": path }]));
    Ok(())
}
