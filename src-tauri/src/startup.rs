//! Starting and stopping the app: the crash log, what's set up before any
//! window, folders and files opened with the app, and what's done on the way out.
use crate::{commands::Opened, emit, state::App};
use std::path::PathBuf;

/// Keep what a panic says in `crash.log` beside the settings, then panic as
/// usual. A release build on Windows has no console to print it to, and a
/// panic where it can't unwind aborts the app, so without this a crash
/// leaves nothing to go on.
pub fn log_panics() {
    let Some(path) = chat_core::settings::dir().map(|d| d.join("crash.log")) else { return };
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        use std::io::Write;
        // The last crash or so is what's wanted: start over once it's big.
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > 512 * 1024) {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(mut log) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let thread = std::thread::current();
            let _ = writeln!(
                log,
                "{} Chat {} panicked on thread {}: {info}\n{}\n",
                chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
                env!("CARGO_PKG_VERSION"),
                thread.name().unwrap_or("unnamed"),
                std::backtrace::Backtrace::force_capture()
            );
        }
        default(info);
    }));
}

/// Before anything else: the crash log, the open-files limit, the login
/// shell's PATH (it takes a moment), and taking children down on signals.
pub fn prepare() {
    chat_core::console::hide();
    log_panics();
    chat_core::raise_open_files();
    chat_core::agent::warm_shell_path();
    chat_core::reap::on_signals();
}

/// Folders and files opened with Chat (Finder's Open With, the Dock icon,
/// `chat <folder>`): folders become projects, files open in tabs. Before
/// the interface is up they wait for its `bootstrap`; after, they're sent.
pub fn open_paths(app: &App, paths: Vec<PathBuf>) {
    let (opened, waiting) = app.with(|c| {
        let mut opened = Vec::new();
        for path in paths {
            if path.is_dir() {
                if let Some(project) = c.open_folder(path) {
                    opened.push(Opened::Project { project });
                }
            } else if path.is_file() {
                opened.push(Opened::File { path });
            }
        }
        // No window up yet: kept for the first to ask.
        let waiting = c.windows.is_empty();
        if waiting {
            c.pending_opens.extend(opened.iter().cloned());
        }
        (opened, waiting)
    });
    if !waiting && !opened.is_empty() {
        app.0.emit.emit(emit::OPEN_PATHS, serde_json::to_value(&opened).unwrap_or_default());
    }
}

/// On the way out: everything to disk, the tool socket gone, and nothing the
/// app started left running.
pub fn quit(app: &App) {
    app.with(|c| c.save_now());
    chat_core::worktree_tool::cleanup();
    chat_core::reap::all();
}
