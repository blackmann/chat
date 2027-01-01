//! Project search (⌘ ⇧ F) and finding files by name (⌘ ⇧ O). One search runs
//! per project; starting another stops it. Files with matches stream to the
//! interface as `project_search:{project}` in batches, tagged with the
//! search's generation so a stale one can't land; the last push says how it
//! ended. Ranges go out in UTF-16, as the interface counts.
use crate::emit::Emit;
use chat_core::project_search::{self as engine, FileMatches, Query, Summary};
use serde::Serialize;
use std::{
    collections::HashMap,
    ops::Range,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::runtime::Handle;

/// How often found files are pushed while a search runs.
const BATCH: Duration = Duration::from_millis(40);
/// A file list this fresh is used again rather than walked anew.
const STALE: Duration = Duration::from_secs(30);
/// Files listed for ⌘ ⇧ O at most per folder.
const MAX_FILES: usize = 50_000;

pub fn event(project: u64) -> String {
    format!("project_search:{project}")
}

/// A line of the results, its ranges in UTF-16.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Line {
    pub number: usize,
    pub text: String,
    pub matches: Vec<(usize, usize)>,
    /// Where the first match is in the file's own line, as bytes: the
    /// interface turns it into characters with the line in hand (a long
    /// line's text here is cut down).
    pub first: Option<(usize, usize)>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Found {
    pub root: usize,
    pub path: PathBuf,
    pub lines: Vec<Line>,
    pub count: usize,
}

/// One push: files found, or how the search ended.
#[derive(Clone, Debug, Serialize)]
pub struct Push {
    pub generation: u64,
    pub files: Vec<Found>,
    pub done: Option<Summary>,
    pub error: Option<String>,
}

/// Byte offset `byte` of `text` in UTF-16 units.
pub fn utf16(text: &str, byte: usize) -> usize {
    let mut byte = byte.min(text.len());
    while !text.is_char_boundary(byte) {
        byte -= 1;
    }
    text[..byte].encode_utf16().count()
}

fn range16(text: &str, r: &Range<usize>) -> (usize, usize) {
    (utf16(text, r.start), utf16(text, r.end))
}

pub fn found(file: FileMatches) -> Found {
    let lines = file
        .lines
        .into_iter()
        .map(|l| Line { matches: l.matches.iter().map(|r| range16(&l.text, r)).collect(), first: l.first.map(|r| (r.start, r.end)), number: l.number, text: l.text })
        .collect();
    Found { root: file.root, path: file.path, lines, count: file.count }
}

struct Run {
    generation: u64,
    cancel: Arc<AtomicBool>,
}

#[derive(Clone)]
pub struct ProjectSearch(Arc<Inner>);

struct Inner {
    emit: Arc<dyn Emit>,
    rt: Handle,
    generation: AtomicU64,
    runs: Mutex<HashMap<u64, Run>>,
    files: Mutex<HashMap<Vec<PathBuf>, (Instant, Arc<Vec<FileItem>>)>>,
}

/// A file ⌘ ⇧ O can open: its path and how it's shown (under its folder's
/// name when the project has several).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileItem {
    pub path: PathBuf,
    pub rel: String,
}

/// What Replace All did.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Replaced {
    pub replaced: usize,
    pub files: usize,
    /// Left alone for their unsaved edits.
    pub skipped: usize,
    pub failed: Option<String>,
    pub written: Vec<PathBuf>,
}

impl ProjectSearch {
    pub fn new(emit: Arc<dyn Emit>, rt: Handle) -> Self {
        Self(Arc::new(Inner { emit, rt, generation: AtomicU64::new(0), runs: Mutex::default(), files: Mutex::default() }))
    }

    /// Stop `project`'s search, if one runs.
    pub fn cancel(&self, project: u64) {
        if let Some(run) = self.0.runs.lock().unwrap_or_else(|e| e.into_inner()).remove(&project) {
            run.cancel.store(true, Ordering::Relaxed);
        }
    }

    /// Search `roots` for `query`, stopping the project's last search. The
    /// generation comes back at once; results follow as pushes.
    pub fn start(&self, project: u64, roots: Vec<PathBuf>, query: Query) -> Result<u64, String> {
        query.matcher()?;
        self.cancel(project);
        let generation = self.0.generation.fetch_add(1, Ordering::Relaxed) + 1;
        let cancel = Arc::new(AtomicBool::new(false));
        self.0.runs.lock().unwrap_or_else(|e| e.into_inner()).insert(project, Run { generation, cancel: cancel.clone() });
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<FileMatches>();
        let walking = {
            let cancel = cancel.clone();
            self.0.rt.spawn_blocking(move || engine::search(&roots, &query, &cancel, move |f| drop(tx.send(f))))
        };
        let this = self.clone();
        self.0.rt.spawn(async move {
            let name = event(project);
            let push = |files: Vec<Found>, done: Option<Summary>, error: Option<String>| {
                this.0.emit.emit(&name, serde_json::to_value(Push { generation, files, done, error }).unwrap_or_default());
            };
            // Files arrive as they're read; they go out in batches, not one push each.
            while let Some(first) = rx.recv().await {
                let mut batch = vec![found(first)];
                while let Ok(more) = rx.try_recv() {
                    batch.push(found(more));
                }
                if cancel.load(Ordering::Relaxed) {
                    return;
                }
                push(batch, None, None);
                tokio::time::sleep(BATCH).await;
            }
            let summary = walking.await.map_err(|e| e.to_string()).and_then(|r| r);
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            match summary {
                Ok(summary) => push(Vec::new(), Some(summary), None),
                Err(e) => push(Vec::new(), None, Some(e)),
            }
            let mut runs = this.0.runs.lock().unwrap_or_else(|e| e.into_inner());
            if runs.get(&project).is_some_and(|r| r.generation == generation) {
                runs.remove(&project);
            }
        });
        Ok(generation)
    }

    /// The files under `roots`, from a list at most half a minute old unless `fresh`.
    pub fn files(&self, roots: &[PathBuf], fresh: bool) -> Arc<Vec<FileItem>> {
        let key = roots.to_vec();
        if !fresh
            && let Some((at, list)) = self.0.files.lock().unwrap_or_else(|e| e.into_inner()).get(&key)
            && at.elapsed() < STALE
        {
            return list.clone();
        }
        let list = Arc::new(list_files(roots));
        self.0.files.lock().unwrap_or_else(|e| e.into_inner()).insert(key, (Instant::now(), list.clone()));
        list
    }
}

/// Files under `root`: what Git tracks or would, or a walk that leaves out
/// what ignore files say outside a repository.
fn files_in(root: &Path) -> Vec<PathBuf> {
    let listed = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .output()
        .ok()
        .filter(|o| o.status.success());
    if let Some(out) = listed {
        return out.stdout.split(|b| *b == 0).filter(|b| !b.is_empty()).take(MAX_FILES).map(|b| root.join(String::from_utf8_lossy(b).as_ref())).collect();
    }
    ignore::WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|e| e.file_name() != ".git" && e.file_name() != "node_modules")
        .build()
        .flatten()
        .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
        .take(MAX_FILES)
        .map(|e| e.into_path())
        .collect()
}

pub fn list_files(roots: &[PathBuf]) -> Vec<FileItem> {
    let several = roots.len() > 1;
    let mut out = Vec::new();
    for root in roots {
        let prefix = several.then(|| chat_core::model::folder_name(root));
        for path in files_in(root) {
            // A deleted file Git still tracks isn't there to open.
            if !path.is_file() {
                continue;
            }
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let rel = match &prefix {
                Some(p) => format!("{p}/{rel}"),
                None => rel,
            };
            out.push(FileItem { path, rel });
        }
    }
    out
}

/// Replace every match of `query` in `paths` with `with`, leaving `dirty`
/// files (unsaved edits) alone.
pub fn replace_all(query: &Query, with: &str, paths: &[PathBuf], dirty: &[PathBuf], relative: impl Fn(&Path) -> String) -> Result<Replaced, String> {
    let matcher = query.matcher()?;
    let mut out = Replaced::default();
    for path in paths {
        if dirty.contains(path) {
            out.skipped += 1;
            continue;
        }
        let Ok(text) = std::fs::read_to_string(path) else { continue };
        let (new, n) = engine::replace_in_text(&text, &matcher, with, query.regex);
        if n == 0 {
            continue;
        }
        if let Err(e) = std::fs::write(path, &new) {
            out.failed = Some(format!("{}: {e}", relative(path)));
            continue;
        }
        out.replaced += n;
        out.files += 1;
        out.written.push(path.clone());
    }
    Ok(out)
}

// ── Commands ────────────────────────────────────────────────────────────────

use tauri::State as S;

#[tauri::command]
pub fn project_search_start(search: S<'_, ProjectSearch>, project: u64, roots: Vec<PathBuf>, query: Query) -> Result<u64, String> {
    search.start(project, roots, query)
}

#[tauri::command]
pub fn project_search_cancel(search: S<'_, ProjectSearch>, project: u64) {
    search.cancel(project)
}

#[tauri::command]
pub async fn project_search_replace(roots: Vec<PathBuf>, query: Query, with: String, paths: Vec<PathBuf>, dirty: Vec<PathBuf>) -> Result<Replaced, String> {
    tokio::task::spawn_blocking(move || {
        let several = roots.len() > 1;
        replace_all(&query, &with, &paths, &dirty, |p| {
            let root = roots.iter().filter(|r| p.starts_with(r)).max_by_key(|r| r.as_os_str().len());
            match root {
                Some(r) if several => format!("{}/{}", chat_core::model::folder_name(r), p.strip_prefix(r).unwrap_or(p).display()),
                Some(r) => p.strip_prefix(r).unwrap_or(p).display().to_string(),
                None => p.display().to_string(),
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn find_files(search: S<'_, ProjectSearch>, roots: Vec<PathBuf>, fresh: bool) -> Result<Vec<FileItem>, ()> {
    let search = search.inner().clone();
    tokio::task::spawn_blocking(move || (*search.files(&roots, fresh)).clone()).await.map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Collect(Mutex<Vec<(String, serde_json::Value)>>);
    impl Emit for Collect {
        fn emit(&self, event: &str, payload: serde_json::Value) {
            self.0.lock().unwrap().push((event.to_string(), payload));
        }
        fn emit_to(&self, _: &str, event: &str, payload: serde_json::Value) {
            self.emit(event, payload);
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("chat-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        dir
    }

    #[test]
    fn ranges_go_out_in_utf16() {
        let file = FileMatches {
            root: 0,
            path: "/a".into(),
            lines: vec![chat_core::project_search::Line { number: 0, text: "é😀 hit".into(), matches: vec![7..10], first: Some(7..10) }],
            count: 1,
        };
        let f = found(file);
        // é is one unit, the emoji two, then a space.
        assert_eq!(f.lines[0].matches, vec![(4, 7)]);
        assert_eq!(f.lines[0].first, Some((7, 10)));
        assert_eq!(utf16("é", 1), 0);
    }

    #[test]
    fn streams_one_search_per_project() {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let dir = scratch("psearch");
        std::fs::write(dir.join("src/a.rs"), "fn needle() {}\nlet x = needle();\n").unwrap();
        std::fs::write(dir.join("notes.md"), "a needle\n").unwrap();
        let emit = Arc::new(Collect(Mutex::default()));
        let search = ProjectSearch::new(emit.clone(), rt.handle().clone());
        let query = Query { text: "needle".into(), ..Default::default() };
        assert!(search.start(7, vec![dir.clone()], Query { regex: true, text: "(".into(), ..Default::default() }).is_err());
        let generation = search.start(7, vec![dir.clone()], query).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let done = loop {
            let pushes: Vec<serde_json::Value> = emit.0.lock().unwrap().iter().filter(|(e, _)| e == "project_search:7").map(|(_, p)| p.clone()).collect();
            if let Some(done) = pushes.iter().find(|p| !p["done"].is_null()) {
                break (pushes.clone(), done.clone());
            }
            assert!(Instant::now() < deadline, "the search never finished");
            std::thread::sleep(Duration::from_millis(20));
        };
        let (pushes, summary) = done;
        assert!(pushes.iter().all(|p| p["generation"] == generation));
        let files: usize = pushes.iter().map(|p| p["files"].as_array().unwrap().len()).sum();
        assert_eq!(files, 2);
        assert_eq!(summary["done"]["matches"], 3);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn replaces_all_but_unsaved_files() {
        let dir = scratch("preplace");
        let (a, b) = (dir.join("a.txt"), dir.join("b.txt"));
        std::fs::write(&a, "old old\n").unwrap();
        std::fs::write(&b, "old\n").unwrap();
        let query = Query { text: "old".into(), ..Default::default() };
        let done = replace_all(&query, "new", &[a.clone(), b.clone()], std::slice::from_ref(&b), |p| p.display().to_string()).unwrap();
        assert_eq!((done.replaced, done.files, done.skipped), (2, 1, 1));
        assert_eq!(std::fs::read_to_string(&a).unwrap(), "new new\n");
        assert_eq!(std::fs::read_to_string(&b).unwrap(), "old\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn lists_files_under_each_folder() {
        let (one, two) = (scratch("pfiles-one"), scratch("pfiles-two"));
        std::fs::write(one.join("src/main.rs"), "").unwrap();
        std::fs::write(two.join("README.md"), "").unwrap();
        let files = list_files(&[one.clone(), two.clone()]);
        let mut rels: Vec<&str> = files.iter().map(|f| f.rel.as_str()).collect();
        rels.sort();
        let (n1, n2) = (chat_core::model::folder_name(&one), chat_core::model::folder_name(&two));
        assert_eq!(rels, {
            let mut want = vec![format!("{n1}/src/main.rs"), format!("{n2}/README.md")];
            want.sort();
            want
        }.iter().map(String::as_str).collect::<Vec<_>>());
        assert_eq!(list_files(std::slice::from_ref(&one))[0].rel, "src/main.rs");
        let _ = std::fs::remove_dir_all(&one);
        let _ = std::fs::remove_dir_all(&two);
    }
}
