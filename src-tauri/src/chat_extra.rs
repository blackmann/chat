//! What the chat view asks beyond the core commands: where a link written in
//! a transcript points on disk (transcript.rs's `link_target`), and which of
//! some paths are files (for pictures a tool returned).
use crate::state::App;
use serde::Serialize;
use std::path::{Component, Path, PathBuf};
use tauri::State;

/// A link's file: where it is, the 1-based lines it names, and what's there.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct LinkFile {
    pub path: PathBuf,
    pub lines: Option<(usize, usize)>,
    pub exists: bool,
    pub file: bool,
}

/// Where a path written in thread `thread` (or, with none, in `project`) is.
/// A relative one is looked for in the thread's worktrees and the project's
/// folders, then among the files the thread touched, then among all the
/// project's files by its ending: agents write paths from whichever package
/// they work in.
#[tauri::command]
pub async fn resolve_link(app: State<'_, App>, thread: Option<usize>, project: Option<chat_core::model::ProjectId>, url: String) -> Result<Option<LinkFile>, String> {
    let (roots, touched) = app.with(|c| {
        let place = thread.and_then(|t| c.thread_at(t));
        let p = place.map(|(p, _)| p).or_else(|| project.and_then(|id| c.projects.iter().position(|p| p.id == id)));
        let Some(p) = p else { return (Vec::new(), Vec::new()) };
        let project = &c.projects[p];
        let mut roots: Vec<PathBuf> = Vec::new();
        let mut touched = Vec::new();
        if let Some((_, i)) = place {
            let t = &project.threads[i];
            roots = project.roots().into_iter().map(|root| t.worktrees.get(&root).cloned().unwrap_or(root)).collect();
            touched = t.files().into_iter().map(|(f, _)| f).collect();
        }
        for root in project.roots() {
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        (roots, touched)
    });
    tokio::task::spawn_blocking(move || {
        let elsewhere = |path: &Path| {
            // A path that climbs out of where it starts ends nothing.
            if path.components().any(|c| !matches!(c, Component::Normal(_))) {
                return None;
            }
            touched.iter().find(|f| f.ends_with(path) && f.exists()).cloned().or_else(|| ending_in(path, roots.iter().flat_map(|r| files_in(r))))
        };
        link_path(&url, &roots, &elsewhere).map(|(path, lines)| LinkFile { exists: path.exists(), file: path.is_file(), path, lines })
    })
    .await
    .map_err(|e| e.to_string())
}

/// Which of `paths` are files.
#[tauri::command]
pub fn paths_are_files(paths: Vec<PathBuf>) -> Vec<bool> {
    paths.iter().map(|p| p.is_file()).collect()
}

/// What a diff row's menu asks of `path`: whether it's a file, and whether a
/// Git repository holds it (chrome.rs's diff_menu and link_entries).
#[tauri::command]
pub fn diff_target(path: PathBuf) -> (bool, bool) {
    (path.is_file(), path.ancestors().skip(1).any(|dir| dir.join(".git").exists()))
}

/// The file a link points at, and the lines it names: `file://` URLs and
/// paths, absolute or relative, ending in `:12`, `:12:3`, `:12-20`, `#L12` or
/// `#L12-L20`. A relative path is looked for under each of `roots`, then
/// wherever `elsewhere` finds it; one that is nowhere reads as under the first root.
pub fn link_path(url: &str, roots: &[PathBuf], elsewhere: &dyn Fn(&Path) -> Option<PathBuf>) -> Option<(PathBuf, Option<(usize, usize)>)> {
    let raw = url.strip_prefix("file://").unwrap_or(url);
    let (raw, anchor) = match raw.split_once('#') {
        Some((p, a)) => (p, Some(a)),
        None => (raw, None),
    };
    let raw = raw.split('?').next().unwrap_or(raw);
    let mut raw = chat_core::paths::from_url_path(&percent_decode(raw)).to_string_lossy().into_owned();
    if raw.starts_with("~/")
        && let Some(home) = chat_core::paths::expand_tilde(&raw)
    {
        raw = home.to_string_lossy().into_owned();
    }
    if raw.is_empty() || raw.contains("://") {
        return None;
    }
    let find = |p: &str| -> Option<PathBuf> {
        let p = Path::new(p);
        if p.is_absolute() {
            return p.exists().then(|| p.to_path_buf());
        }
        under_roots(p, roots).or_else(|| elsewhere(p))
    };
    let mut lines = anchor.and_then(anchor_lines);
    // A trailing `:line`, `:line:col` or `:line-line`, unless it's the file's name.
    let mut candidate = raw.as_str();
    let mut suffix = Vec::new();
    let mut found = find(candidate);
    for _ in 0..2 {
        if found.is_some() {
            break;
        }
        match candidate.rsplit_once(':') {
            Some((head, tail)) if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit() || b == b'-') => {
                suffix.insert(0, tail);
                candidate = head;
                found = find(candidate);
            }
            _ => break,
        }
    }
    if lines.is_none()
        && let Some(first) = suffix.first()
    {
        lines = line_range(first);
    }
    let path = found.unwrap_or_else(|| match roots.first() {
        Some(root) if Path::new(candidate).is_relative() => root.join(candidate),
        _ => PathBuf::from(candidate),
    });
    Some((path, lines))
}

/// A relative path under one of a project's folders, the first winning. Agents
/// also write a folder's own name in front (`backend/src/x.rs`).
fn under_roots(path: &Path, roots: &[PathBuf]) -> Option<PathBuf> {
    let joined = roots.iter().map(|root| root.join(path)).find(|p| p.exists());
    joined.or_else(|| {
        let mut parts = path.components();
        let first = parts.next()?;
        let rest = parts.as_path();
        roots.iter().filter(|root| root.file_name() == Some(first.as_os_str())).map(|root| root.join(rest)).find(|p| p.exists())
    })
}

/// The one of `files` that `path` is the end of, the first of those nearest a root.
fn ending_in(path: &Path, files: impl IntoIterator<Item = PathBuf>) -> Option<PathBuf> {
    let mut best: Option<(usize, PathBuf)> = None;
    for file in files {
        if !file.ends_with(path) {
            continue;
        }
        let depth = file.components().count();
        if best.as_ref().is_none_or(|(d, _)| depth < *d) {
            best = Some((depth, file));
        }
    }
    best.map(|(_, file)| file)
}

fn line_range(s: &str) -> Option<(usize, usize)> {
    let (a, b) = s.split_once('-').unwrap_or((s, s));
    let a: usize = a.parse().ok().filter(|&n| n > 0)?;
    let b = b.parse::<usize>().unwrap_or(a).max(a);
    Some((a, b))
}

fn anchor_lines(anchor: &str) -> Option<(usize, usize)> {
    let a = anchor.strip_prefix('L')?;
    line_range(&a.replace("-L", "-"))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && let Some(b) = s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(b);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// Folders a plain walk passes over.
const SKIPPED: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".next", ".venv", "__pycache__"];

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_links_resolve_against_the_project() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let roots = [root.to_path_buf()];
        let file = root.join("src/chat_extra.rs");
        for (url, lines) in [
            ("src/chat_extra.rs", None),
            ("src/chat_extra.rs:12", Some((12, 12))),
            ("src/chat_extra.rs:12:4", Some((12, 12))),
            ("src/chat_extra.rs:12-20", Some((12, 20))),
            ("src/chat_extra.rs#L12", Some((12, 12))),
            ("src/chat_extra.rs#L12-L20", Some((12, 20))),
        ] {
            assert_eq!(link_path(url, &roots, &|_| None), Some((file.clone(), lines)), "{url}");
        }
        let file_url = format!("file://{}#L3", file.display());
        assert_eq!(link_path(&file_url, &[], &|_| None), Some((file.clone(), Some((3, 3)))));
        assert_eq!(link_path("/tmp/a%20b.txt", &[], &|_| None), Some((PathBuf::from("/tmp/a b.txt"), None)));
        assert_eq!(link_path("zed://file", &roots, &|_| None), None);
    }

    #[test]
    fn file_links_resolve_in_any_of_a_projects_folders() {
        let dir = std::env::temp_dir().join(format!("chat-extra-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let (web, api) = (dir.join("web"), dir.join("api"));
        let migration = api.join("packages/db/src/migrations/1-create.ts");
        std::fs::create_dir_all(web.join("src")).unwrap();
        std::fs::create_dir_all(migration.parent().unwrap()).unwrap();
        std::fs::write(&migration, "").unwrap();
        std::fs::write(api.join("package.json"), "").unwrap();
        let roots = [web.clone(), api.clone()];
        let files = || vec![web.join("src/migrations/1-create.ts.bak"), migration.clone(), api.join("package.json")];
        let elsewhere = |path: &Path| ending_in(path, files());
        assert_eq!(link_path("package.json:3", &roots, &|_| None), Some((api.join("package.json"), Some((3, 3)))));
        assert_eq!(link_path("api/package.json", &roots, &|_| None), Some((api.join("package.json"), None)));
        assert_eq!(link_path("src/migrations/1-create.ts#L2", &roots, &elsewhere), Some((migration.clone(), Some((2, 2)))));
        assert_eq!(link_path("1-create.ts:7:1", &roots, &elsewhere), Some((migration.clone(), Some((7, 7)))));
        assert_eq!(link_path("create.ts", &roots, &elsewhere), Some((web.join("create.ts"), None)));
        let _ = std::fs::remove_dir_all(dir);
    }
}
