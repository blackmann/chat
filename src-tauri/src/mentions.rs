//! What the composer asks of the disk and the clipboard (ported from the GPUI
//! workspace's mentions.rs and composer_view.rs): the project's files, folders
//! and symbols to mention with `@`, chips for dropped or pasted paths, and
//! pictures pasted in, kept in the images folder.
use crate::state::App;
use chat_core::model::ProjectId;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

type Res<T> = Result<T, String>;

/// Files the index reads symbols from, and how large each may be.
const SYMBOL_FILES: usize = 4000;
const SYMBOL_FILE_SIZE: u64 = 256 * 1024;
/// Names a plain walk (outside a repository) leaves alone.
const SKIPPED: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".next", ".venv", "__pycache__", ".DS_Store"];

/// Something that can be mentioned. `kind` is `file`, `dir`, or a symbol's
/// keyword (`fn`, `struct`…). Matching and ranking happen in the interface.
#[derive(Clone, Debug, Serialize)]
pub struct Candidate {
    pub label: String,
    /// The folder it's in, relative to the project; for a symbol, `file:line`.
    pub detail: String,
    /// What the agent gets in the chip's place.
    pub sent: String,
    pub path: PathBuf,
    pub kind: &'static str,
}

/// How a path is sent to the agent: relative to the project where it can be.
pub fn sent_path(path: &Path, root: Option<&Path>) -> String {
    let shown = root.and_then(|root| path.strip_prefix(root).ok()).filter(|path| !path.as_os_str().is_empty()).unwrap_or(path);
    format!("@{}", shown.to_string_lossy())
}

/// Files under `root`: what Git tracks or would, or a plain walk outside a repository.
fn files_in(root: &Path) -> Vec<PathBuf> {
    let listed = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .output()
        .ok()
        .filter(|o| o.status.success());
    if let Some(out) = listed {
        return out.stdout.split(|b| *b == 0).filter(|b| !b.is_empty()).map(|b| root.join(String::from_utf8_lossy(b).as_ref())).collect();
    }
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            if SKIPPED.contains(&entry.file_name().to_string_lossy().as_ref()) {
                continue;
            }
            match entry.file_type() {
                Ok(t) if t.is_dir() => stack.push(entry.path()),
                Ok(_) => out.push(entry.path()),
                Err(_) => {}
            }
            if out.len() > 20_000 {
                return out;
            }
        }
    }
    out
}

/// Whether a file is code worth reading declarations from.
fn is_code(path: &Path) -> bool {
    const CODE: &[&str] = &[
        "rs", "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "py", "go", "swift", "kt", "kts", "java", "scala", "c", "h", "cpp", "cc", "hpp", "m", "mm",
        "cs", "rb", "php", "lua", "zig", "ex", "exs", "hs", "ml", "dart", "vue", "svelte", "sh", "bash", "zsh",
    ];
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| CODE.contains(&e.to_ascii_lowercase().as_str()))
}

/// Declarations worth mentioning, found line by line: name, kind, line number.
pub fn symbols(text: &str) -> Vec<(String, &'static str, usize)> {
    const PREFIXES: &[&str] = &[
        "pub(crate) ", "pub(super) ", "pub ", "export default ", "export ", "async ", "static ", "public ", "private ", "protected ", "abstract ", "unsafe ",
        "final ", "open ", "internal ",
    ];
    const KEYWORDS: &[(&str, &str)] = &[
        ("fn ", "fn"),
        ("struct ", "struct"),
        ("enum ", "enum"),
        ("trait ", "trait"),
        ("type ", "type"),
        ("class ", "class"),
        ("interface ", "interface"),
        ("def ", "def"),
        ("function ", "function"),
        ("func ", "func"),
        ("protocol ", "protocol"),
    ];
    let mut out = Vec::new();
    for (n, line) in text.lines().enumerate() {
        let mut rest = line.trim_start();
        // Deeply nested lines are rarely declarations anyone names.
        if line.len() - rest.len() > 8 {
            continue;
        }
        while let Some(stripped) = PREFIXES.iter().find_map(|p| rest.strip_prefix(p)) {
            rest = stripped;
        }
        for (keyword, kind) in KEYWORDS {
            if let Some(after) = rest.strip_prefix(keyword) {
                let name: String = after.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$').collect();
                if !name.is_empty() {
                    out.push((name, *kind, n + 1));
                }
                break;
            }
        }
    }
    out
}

/// Everything in the project's folders that can be mentioned.
fn build(roots: &[PathBuf], primary: Option<&Path>) -> Vec<Candidate> {
    let several = roots.len() > 1;
    let mut items = Vec::new();
    let mut dirs = std::collections::BTreeSet::new();
    let mut code_files = 0;
    for root in roots {
        let prefix = several.then(|| chat_core::model::folder_name(root));
        let shown = |path: &Path| {
            let rel = path.strip_prefix(root).unwrap_or(path).to_string_lossy().into_owned();
            match &prefix {
                Some(p) => format!("{p}/{rel}"),
                None => rel,
            }
        };
        for file in files_in(root) {
            let rel = shown(&file);
            for dir in file.parent().into_iter().flat_map(Path::ancestors) {
                if dir.starts_with(root) && dir != root.as_path() {
                    dirs.insert((dir.to_path_buf(), shown(dir)));
                } else {
                    break;
                }
            }
            if code_files < SYMBOL_FILES && is_code(&file) && std::fs::metadata(&file).is_ok_and(|m| m.len() <= SYMBOL_FILE_SIZE) {
                code_files += 1;
                if let Ok(text) = std::fs::read_to_string(&file) {
                    for (symbol, kind, line) in symbols(&text) {
                        items.push(Candidate { sent: format!("`{symbol}` ({}:{line})", sent_path(&file, primary)), detail: format!("{rel}:{line}"), label: symbol, path: file.clone(), kind });
                    }
                }
            }
            let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            items.push(Candidate { detail: rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default(), sent: sent_path(&file, primary), label: name, path: file, kind: "file" });
        }
    }
    for (dir, rel) in dirs {
        items.push(Candidate {
            label: chat_core::model::folder_name(&dir),
            detail: rel.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default(),
            sent: sent_path(&dir, primary),
            path: dir,
            kind: "dir",
        });
    }
    items
}

fn roots_of(app: &App, project: ProjectId) -> Option<(Vec<PathBuf>, Option<PathBuf>)> {
    app.with(|c| c.projects.iter().find(|p| p.id == project).map(|p| (p.roots(), p.path.clone())))
}

/// The project's files, folders and symbols, for the `@` menu.
#[tauri::command]
pub async fn mention_index(app: State<'_, App>, project: ProjectId) -> Res<Vec<Candidate>> {
    let (roots, primary) = roots_of(&app, project).ok_or("No such project.")?;
    tokio::task::spawn_blocking(move || build(&roots, primary.as_deref())).await.map_err(|e| e.to_string())
}

/// A dropped or pasted path as its chip needs it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Dropped {
    /// What the chip shows: the original's name.
    pub name: String,
    /// What the chip stands for: the original, or the copy kept of one macOS
    /// would clear from its temporary folder.
    pub path: PathBuf,
    pub dir: bool,
    pub sent: String,
    /// A picture to preview on hover.
    pub image: Option<PathBuf>,
}

/// Chips for paths, as GPUI's `dropped_paths`. A copy `keep` makes is sent
/// whole, as pasted images are, since only that attaches it as an image.
fn dropped(paths: &[PathBuf], root: Option<&Path>, keep: impl Fn(&Path) -> Option<PathBuf>) -> Vec<Dropped> {
    paths
        .iter()
        .map(|path| {
            let name = path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned();
            let image = |p: &Path| chat_core::agent::is_image(&p.to_string_lossy()).then(|| p.to_path_buf());
            match keep(path) {
                Some(copy) => Dropped { name, sent: sent_path(&copy, None), image: image(&copy), path: copy, dir: false },
                None => Dropped { name, sent: sent_path(path, root), image: image(path), dir: path.is_dir(), path: path.clone() },
            }
        })
        .collect()
}

fn primary_of(app: &App, project: Option<ProjectId>) -> Option<PathBuf> {
    let project = project?;
    app.with(|c| c.projects.iter().find(|p| p.id == project).and_then(|p| p.path.clone()))
}

/// Dropped or attached files and folders, as chips for `project`.
/// Off the main thread, as a recording's copy can take a while on another disk.
#[tauri::command(async)]
pub fn mention_paths(app: State<'_, App>, project: Option<ProjectId>, paths: Vec<PathBuf>) -> Vec<Dropped> {
    let root = primary_of(&app, project);
    dropped(&paths, root.as_deref(), chat_core::agent::keep_dropped_file)
}

/// What a paste brings that isn't text.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Pasted {
    /// Files copied in Finder, as chips.
    Files { files: Vec<Dropped> },
    /// A picture, kept in the images folder.
    Image { path: PathBuf },
}

/// Files copied in Finder go into the message as chips, as if dropped. An
/// image on the clipboard goes in as a copy in the images folder, unless
/// `text` beside it is what was meant. Null: paste the text.
#[tauri::command]
pub fn paste_attachments(app: State<'_, App>, project: Option<ProjectId>, text: Option<String>) -> Option<Pasted> {
    let files = chat_core::pasteboard::files();
    if !files.is_empty() {
        let root = primary_of(&app, project);
        return Some(Pasted::Files { files: dropped(&files, root.as_deref(), chat_core::agent::keep_dropped_file) });
    }
    if text.as_deref().is_some_and(chat_core::pasteboard::prefers_text) {
        return None;
    }
    let (bytes, ext) = chat_core::pasteboard::image()?;
    chat_core::agent::store_image(&bytes, ext).map(|path| Pasted::Image { path })
}

/// A picture the webview's clipboard handed over (where the pasteboard isn't
/// read directly), in base64, kept in the images folder.
#[tauri::command]
pub fn store_pasted_image(data: String, mime: String) -> Option<PathBuf> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).ok()?;
    let (bytes, ext) = chat_core::pasteboard::usable(bytes, &mime)?;
    chat_core::agent::store_image(&bytes, ext)
}

/// What each setting was when the thread's session opened, to go back to.
#[tauri::command]
pub fn setting_defaults(app: State<'_, App>, thread: usize) -> Vec<(String, String)> {
    app.with(|c| c.thread(thread).map(|t| t.defaults.clone()).unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_declarations() {
        let found = symbols("pub struct Workspace {\n    pub fn new() {}\nexport default function App() {}\nclass Foo:\n");
        let names: Vec<_> = found.iter().map(|(n, k, l)| (n.as_str(), *k, *l)).collect();
        assert_eq!(names, [("Workspace", "struct", 1), ("new", "fn", 2), ("App", "function", 3), ("Foo", "class", 4)]);
    }

    #[test]
    fn dropped_screenshot_chip_points_at_its_kept_copy() {
        let shot = Path::new("/var/folders/x/T/TemporaryItems/NSIRD_screencaptureui_x/Screenshot 1.png");
        let copy = Path::new("/config/images/00ab.png");
        let hero = Path::new("/project/public/hero.png");
        let keep = |p: &Path| (p == shot).then(|| copy.to_path_buf());
        let chips = dropped(&[shot.to_path_buf(), hero.to_path_buf()], Some(Path::new("/project")), keep);
        assert_eq!(chips[0].name, "Screenshot 1.png");
        assert_eq!(chips[0].sent, "@/config/images/00ab.png");
        assert_eq!(chips[0].image.as_deref(), Some(copy));
        assert_eq!(chips[1].sent, "@public/hero.png");
        // A project holding the images folder still sends the copy's whole path.
        let chips = dropped(&[shot.to_path_buf()], Some(Path::new("/config")), keep);
        assert_eq!(chips[0].sent, "@/config/images/00ab.png");
    }

    #[test]
    fn external_files_send_their_absolute_path() {
        assert_eq!(sent_path(Path::new("/tmp/example.txt"), Some(Path::new("/project"))), "@/tmp/example.txt");
        assert_eq!(sent_path(Path::new("/project/src/main.rs"), Some(Path::new("/project"))), "@src/main.rs");
    }
}
