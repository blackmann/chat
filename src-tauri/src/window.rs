//! The app's windows. Each is a plain window holding the interface as a
//! transparent child webview on top ("ui" in the first window, "ui-<label>"
//! in the rest), so the browser tab's pages can go under it (see layers.rs).
//! Their title bars are transparent, with the traffic lights over the
//! interface where AppKit puts them, as in the GPUI app.
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl, Window, webview::WebviewBuilder, window::WindowBuilder};

/// What a window is for; the interface reads it from its URL (`?window=`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// The workspace: rail, threads, tabs and the side panel.
    Main,
    /// One thing on its own (a file, a thread), popped out of a main window.
    Detached,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Main => "main",
            Kind::Detached => "detached",
        }
    }
}

/// The interface webview's label in window `window`.
pub fn ui_label(window: &str) -> String {
    if window == crate::state::MAIN { "ui".into() } else { format!("ui-{window}") }
}

/// Leave other apps in front: for dev runs while someone's at the machine.
pub fn quiet() -> bool {
    std::env::var_os("CHAT_NO_FOCUS").is_some() || headless()
}

/// Run with nothing on screen (debug builds on the Mac, for `e2e/`): windows
/// are there and draw, but can't be seen or clicked, and there's no Dock icon.
pub fn headless() -> bool {
    cfg!(all(debug_assertions, target_os = "macos")) && std::env::var_os("CHAT_HEADLESS").is_some()
}

/// Order in a window built hidden for a headless run, unseen. WebKit stops
/// drawing for a window that's closed or ordered out, so it has to be in.
pub fn order_in_unseen(window: &Window) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let of = window.clone();
        window.run_on_main_thread(move || {
            if let Ok(ns) = of.ns_window() {
                unsafe { crate::layers::mac::order_in_unseen(ns.cast()) }
            }
        })?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(())
}

/// Percent-encodes a query value (RFC 3986's unreserved characters, and `/`, kept).
fn encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// A window of `kind` under `label`, its interface told `params` in its URL.
pub fn open(app: &AppHandle, label: &str, kind: Kind, params: &[(&str, &str)]) -> tauri::Result<Window> {
    let (least_width, least_height) = if kind == Kind::Main { (980., 600.) } else { (420., 300.) };
    // The first window opens where it was left; others, and a first launch, in the middle.
    let kept = if label == crate::state::MAIN { crate::window_place::kept(app) } else { None };
    let (width, height) = match (kind, kept) {
        (_, Some(at)) => (at.width.max(least_width), at.height.max(least_height)),
        (Kind::Main, None) => (1440., 900.),
        (Kind::Detached, None) => (900., 760.),
    };
    // From a config: it's the only way a plain window takes the overlay title bar.
    let config: tauri::utils::config::WindowConfig = serde_json::from_value(serde_json::json!({
        "label": label,
        "title": "Chat",
        "width": width,
        "height": height,
        "minWidth": least_width,
        "minHeight": least_height,
        "x": kept.map(|at| at.x),
        "y": kept.map(|at| at.y),
        "center": kept.is_none(),
        "maximized": kept.is_some_and(|at| at.maximized),
        "focus": !quiet(),
        "visible": !headless(),
        "titleBarStyle": "Overlay",
        "hiddenTitle": true,
    }))
    .map_err(|e| tauri::Error::Anyhow(e.into()))?;
    let window = WindowBuilder::from_config(app, &config)?.build()?;
    let mut query = format!("window={}", kind.name());
    for (key, value) in params {
        query.push_str(&format!("&{key}={}", encode(value)));
    }
    let url = WebviewUrl::App(format!("index.html?{query}").into());
    // The size asked for: a window just built may not know its own yet, and
    // auto_resize only scales what it starts with.
    let size = LogicalSize::new(width, height);
    // Pages go under this one as they open; it stays on top and fills the window.
    // Its drag-drop handler tells the interface where Finder's files land
    // (src/app/drops.ts); drags inside the interface use the pointer instead.
    let ui = window.add_child(
        WebviewBuilder::new(ui_label(label), url).transparent(true).auto_resize().accept_first_mouse(true),
        LogicalPosition::new(0., 0.),
        LogicalSize::new(size.width, size.height),
    )?;
    crate::layers::install(&ui)?;
    if headless() {
        crate::layers::draw_unseen(&ui);
        order_in_unseen(&window)?;
    }
    // A window of its own going lets go of what it held (popouts.rs).
    if kind == Kind::Detached {
        let (handle, label) = (app.clone(), label.to_string());
        window.on_window_event(move |event| {
            if let tauri::WindowEvent::Destroyed = event
                && let Some(popouts) = handle.try_state::<crate::popouts::Popouts>()
            {
                popouts.forget(&handle, &label);
            }
        });
    }
    Ok(window)
}

pub fn open_main(app: &AppHandle) -> tauri::Result<Window> {
    open(app, crate::state::MAIN, Kind::Main, &[])
}

/// The first free label of `prefix-N`, N from 2.
fn next_label(app: &AppHandle, prefix: &str) -> String {
    (2..).map(|n| format!("{prefix}-{n}")).find(|l| app.get_window(l).is_none()).unwrap_or_default()
}

/// Another window like the main one (File › New Window), under the next free label.
pub fn open_another(app: &AppHandle) -> tauri::Result<Window> {
    let label = next_label(app, crate::state::MAIN);
    open(app, &label, Kind::Main, &[])
}

/// A window of its own for one thing: `params` say what (`file=<path>`, `thread=<id>`).
pub fn open_detached(app: &AppHandle, params: &[(&str, &str)]) -> tauri::Result<Window> {
    let label = next_label(app, "detached");
    open(app, &label, Kind::Detached, params)
}

/// Open a detached window; says its label.
#[tauri::command]
pub fn open_detached_window(handle: AppHandle, params: std::collections::HashMap<String, String>) -> Result<String, String> {
    let pairs: Vec<(&str, &str)> = params.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    open_detached(&handle, &pairs).map(|w| w.label().to_string()).map_err(|e| e.to_string())
}

/// Bring the app and `label`'s window forward, unless it's to stay behind.
pub fn raise(app: &AppHandle, label: &str) {
    if quiet() {
        return;
    }
    let window = app.get_window(label).or_else(|| app.get_window(crate::state::MAIN));
    if let Some(window) = window {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
