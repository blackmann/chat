//! Dev builds only: run JavaScript in a window's interface from a shell, so
//! the app can be driven and checked through its own code paths rather than
//! synthesized OS input (which steals focus from whoever is at the machine).
//!
//! `CHAT_DEBUG_SOCKET=/tmp/chat.sock pnpm tauri dev`, then per connection send
//! the webview's label on the first line and a script after it; the reply is
//! the script's value as JSON. A first line of `!menu <item> [window]` picks
//! a menu bar item instead, as a click or its shortcut would.
use tauri::AppHandle;

#[cfg(all(debug_assertions, unix))]
pub fn serve(app: &AppHandle) {
    use std::io::{Read, Write};
    use tauri::Manager;
    let Some(path) = std::env::var_os("CHAT_DEBUG_SOCKET") else { return };
    let _ = std::fs::remove_file(&path);
    let listener = match std::os::unix::net::UnixListener::bind(&path) {
        Ok(l) => l,
        Err(e) => return eprintln!("debug socket: {e}"),
    };
    let app = app.clone();
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut input = String::new();
            if stream.read_to_string(&mut input).is_err() {
                continue;
            }
            let (label, script) = input.split_once('\n').unwrap_or(("ui", input.as_str()));
            if let Some(asked) = label.trim().strip_prefix("!menu ") {
                let mut words = asked.split_whitespace();
                if let Some(item) = words.next() {
                    crate::menu::pick(&app, item, words.next());
                }
                let _ = stream.write_all(b"true");
                continue;
            }
            let reply = match app.get_webview(label.trim()) {
                Some(webview) => {
                    let (tx, rx) = std::sync::mpsc::channel();
                    match webview.eval_with_callback(script, move |r| drop(tx.send(r))) {
                        Ok(()) => rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap_or_else(|_| "\"<timeout>\"".into()),
                        Err(e) => format!("{:?}", e.to_string()),
                    }
                }
                None => format!("{:?}", format!("no webview {label}")),
            };
            let _ = stream.write_all(reply.as_bytes());
        }
    });
}

#[cfg(not(all(debug_assertions, unix)))]
pub fn serve(_: &AppHandle) {}
