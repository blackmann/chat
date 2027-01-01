//! Files for the Files page and file tabs: folder listings (faded where git
//! ignores them), reading and writing files, making, moving, renaming and
//! trashing them, revealing them and opening them in other apps, and watching
//! open files so a tab hears when its file changes on disk. Pictures and
//! videos aren't read here: the webview loads them through the asset protocol.
use crate::emit::{self, Emit};
use notify::{RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

/// Folders that are never worth walking into.
pub const SKIPPED: &[&str] = &[".git", ".DS_Store", "node_modules", "target"];
/// Files larger than this aren't opened in a tab.
pub const MAX_FILE: u64 = 2 * 1024 * 1024;

/// A file or folder in the Files page.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Entry {
    pub name: String,
    pub path: PathBuf,
    pub dir: bool,
    /// Git ignores it, or a folder it's in: shown faded.
    pub ignored: bool,
}

/// A folder's entries, folders first, then files, each by name. With
/// `ignored`, the folder is itself ignored, and so is everything in it.
pub fn list(dir: &Path, ignored: bool) -> Vec<Entry> {
    // What a gitignore-aware walk one level down keeps; the rest git ignores.
    // It reads every `.gitignore` from the repository's root down, the
    // repository's own excludes and the user's global ones.
    let kept: HashSet<PathBuf> =
        if ignored { HashSet::new() } else { ignore::WalkBuilder::new(dir).max_depth(Some(1)).hidden(false).build().flatten().map(|e| e.into_path()).collect() };
    let mut entries: Vec<Entry> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let path = e.path();
            let dir = e.file_type().is_ok_and(|t| t.is_dir());
            (!SKIPPED.contains(&name.as_str())).then(|| Entry {
                // A folder git keeps can still hold only what it ignores.
                ignored: ignored || !kept.contains(&path) || (dir && holds_only_ignored(&path)),
                dir,
                path,
                name,
            })
        })
        .collect();
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    entries
}

/// Whether a folder has something in it, but no file anywhere beneath it that
/// git doesn't ignore. The walk skips ignored folders, and stops at the first
/// file it keeps, so it stays short either way.
fn holds_only_ignored(dir: &Path) -> bool {
    let has_any = std::fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some());
    has_any
        && !ignore::WalkBuilder::new(dir)
            .hidden(false)
            .filter_entry(|e| !SKIPPED.contains(&e.file_name().to_string_lossy().as_ref()))
            .build()
            .flatten()
            .any(|e| e.file_type().is_some_and(|t| !t.is_dir()))
}

/// A file as a tab shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileRead {
    Text { text: String, size: u64 },
    TooLarge { size: u64 },
    /// Not text; a picture or a video shows through the asset protocol instead.
    Binary { size: u64 },
    Missing { error: String },
}

pub fn read(path: &Path) -> FileRead {
    let size = match std::fs::metadata(path) {
        Ok(m) => m.len(),
        Err(e) => return FileRead::Missing { error: e.to_string() },
    };
    if size > MAX_FILE {
        return FileRead::TooLarge { size };
    }
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) => return FileRead::Missing { error: e.to_string() },
    };
    // A NUL early on is a binary file, whatever decodes.
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return FileRead::Binary { size };
    }
    match String::from_utf8(bytes) {
        Ok(text) => FileRead::Text { text, size },
        Err(_) => FileRead::Binary { size },
    }
}

pub fn write(path: &Path, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| e.to_string())
}

/// Make a file or folder in `dir`; `name` may hold folders (`a/b.rs`), made
/// on the way. Says where it is.
pub fn create(dir: &Path, name: &str, folder: bool) -> Result<PathBuf, String> {
    // A name may be a path ("ui/button.rs"): the folders on the way are made too.
    let name = name.trim().trim_end_matches('/');
    if name.is_empty() {
        return Err("Type a name.".into());
    }
    if !Path::new(name).components().all(|c| matches!(c, std::path::Component::Normal(_))) {
        return Err("That name can't be used.".into());
    }
    let path = dir.join(name);
    // A dangling link is there too.
    if std::fs::symlink_metadata(&path).is_ok() {
        return Err(format!("{name} already exists."));
    }
    if folder {
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    } else {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
    }
    Ok(path)
}

/// Move `path` into the folder `dir`, under a free name. Says where it went.
pub fn move_into(path: &Path, dir: &Path) -> Result<PathBuf, String> {
    if dir.starts_with(path) {
        return Err("A folder can't go inside itself.".into());
    }
    chat_core::copy::move_into(path, dir).map_err(|e| e.to_string())
}

/// Copy what was dropped from Finder into `dir`, each under a free name.
pub fn copy_into(paths: &[PathBuf], dir: &Path) -> Vec<Result<PathBuf, String>> {
    paths.iter().map(|p| chat_core::copy::copy_into(p, dir).map_err(|e| e.to_string())).collect()
}

/// Give `path` a new name in its folder. Says where it is now.
pub fn rename(path: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    if name.is_empty() || name.contains('/') {
        return Err("Type a name, without slashes.".into());
    }
    let to = path.parent().ok_or("That can't be renamed.")?.join(name);
    if to == path {
        return Ok(to);
    }
    if to.exists() {
        return Err(format!("{name} already exists."));
    }
    std::fs::rename(path, &to).map_err(|e| e.to_string())?;
    Ok(to)
}

/// Show `path` in Finder (Explorer, the file manager), selected.
pub fn reveal(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let status = std::process::Command::new("open").arg("-R").arg(path).status();
    #[cfg(windows)]
    let status = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).status();
    #[cfg(not(any(target_os = "macos", windows)))]
    let status = std::process::Command::new("xdg-open").arg(path.parent().unwrap_or(path)).status();
    status.map(|_| ()).map_err(|e| e.to_string())
}

/// What a watched file did.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Change {
    Modified,
    Removed,
}

#[derive(Clone, Debug, Serialize)]
pub struct FileChanged {
    pub path: PathBuf,
    pub change: Change,
}

/// Open files, watched through their folders: `file_changed` goes out when
/// one changes on disk. Counted, as several tabs and windows can show one.
pub struct Watch {
    inner: Arc<Mutex<WatchState>>,
}

struct WatchState {
    watcher: Option<notify::RecommendedWatcher>,
    files: HashMap<PathBuf, usize>,
    dirs: HashMap<PathBuf, usize>,
}

impl Watch {
    pub fn new(emit: Arc<dyn Emit>) -> Self {
        let inner = Arc::new(Mutex::new(WatchState { watcher: None, files: HashMap::new(), dirs: HashMap::new() }));
        let state = Arc::downgrade(&inner);
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let Ok(event) = event else { return };
            let Some(state) = state.upgrade() else { return };
            let watched: Vec<PathBuf> = {
                let state = state.lock().unwrap_or_else(|e| e.into_inner());
                event.paths.iter().filter(|p| state.files.contains_key(*p)).cloned().collect()
            };
            for path in watched {
                if matches!(event.kind, notify::EventKind::Access(_)) {
                    continue;
                }
                let change = if path.exists() { Change::Modified } else { Change::Removed };
                emit.emit(emit::FILE_CHANGED, serde_json::to_value(FileChanged { path, change }).unwrap_or_default());
            }
        });
        inner.lock().unwrap_or_else(|e| e.into_inner()).watcher = watcher.ok();
        Self { inner }
    }

    pub fn watch(&self, path: &Path) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        *state.files.entry(path.to_path_buf()).or_default() += 1;
        let Some(dir) = path.parent().map(Path::to_path_buf) else { return };
        let count = state.dirs.entry(dir.clone()).or_default();
        *count += 1;
        if *count == 1
            && let Some(w) = &mut state.watcher
        {
            // The folder, not the file: editors save by replacing the file, which a watch on it would lose.
            let _ = w.watch(&dir, RecursiveMode::NonRecursive);
        }
    }

    pub fn unwatch(&self, path: &Path) {
        let mut state = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        match state.files.get_mut(path) {
            Some(n) if *n > 1 => {
                *n -= 1;
                return;
            }
            Some(_) => {
                state.files.remove(path);
            }
            None => return,
        }
        let Some(dir) = path.parent().map(Path::to_path_buf) else { return };
        let gone = match state.dirs.get_mut(&dir) {
            Some(n) if *n > 1 => {
                *n -= 1;
                false
            }
            Some(_) => true,
            None => false,
        };
        if gone {
            state.dirs.remove(&dir);
            if let Some(w) = &mut state.watcher {
                let _ = w.unwatch(&dir);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ignored(entries: &[Entry], name: &str) -> bool {
        entries.iter().find(|e| e.name == name).unwrap_or_else(|| panic!("{name} isn't listed")).ignored
    }

    #[test]
    fn marks_what_git_ignores() {
        let dir = std::env::temp_dir().join(format!("chat-ignored-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for (path, text) in [
            (".gitignore", "build/\n*.log\n"),
            ("main.rs", ""),
            ("debug.log", ""),
            ("build/out.txt", ""),
            ("nested/.gitignore", "secret.txt\n"),
            ("nested/secret.txt", ""),
            ("nested/kept.txt", ""),
            ("cache/.gitignore", "*\n"),
            ("cache/blob.bin", ""),
            ("logs/today.log", ""),
            ("node_modules/x.js", ""),
        ] {
            let path = dir.join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&dir).output().unwrap().status.success());
        let top = list(&dir, false);
        assert!(!top.iter().any(|e| e.name == "node_modules"), "skipped folders aren't listed");
        assert!(top[0].dir, "folders first");
        assert!(!ignored(&top, "main.rs") && !ignored(&top, ".gitignore") && !ignored(&top, "nested"));
        assert!(ignored(&top, "debug.log") && ignored(&top, "build"));
        assert!(ignored(&top, "cache") && ignored(&top, "logs"));
        let nested = list(&dir.join("nested"), false);
        assert!(ignored(&nested, "secret.txt") && !ignored(&nested, "kept.txt"));
        assert!(ignored(&list(&dir.join("build"), true), "out.txt"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn reads_text_and_tells_binary_and_large_apart() {
        let dir = std::env::temp_dir().join(format!("chat-read-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "hi").unwrap();
        std::fs::write(dir.join("b.bin"), [0u8, 1, 2]).unwrap();
        std::fs::write(dir.join("big.txt"), vec![b'x'; MAX_FILE as usize + 1]).unwrap();
        assert_eq!(read(&dir.join("a.txt")), FileRead::Text { text: "hi".into(), size: 2 });
        assert_eq!(read(&dir.join("b.bin")), FileRead::Binary { size: 3 });
        assert!(matches!(read(&dir.join("big.txt")), FileRead::TooLarge { .. }));
        assert!(matches!(read(&dir.join("none")), FileRead::Missing { .. }));
        let made = create(&dir, "x/y/z.rs", false).unwrap();
        assert!(made.is_file());
        assert!(create(&dir, "../out", false).is_err());
        let renamed = rename(&made, "w.rs").unwrap();
        assert!(renamed.is_file() && !made.exists());
        let moved = move_into(&renamed, &dir).unwrap();
        assert_eq!(moved, dir.join("w.rs"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
