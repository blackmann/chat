//! Pictures a file tab can't draw itself (media.rs): videos, and images the
//! webview doesn't decode, show as a still Quick Look renders; either opens
//! in the system's own app.
use std::path::{Path, PathBuf};

/// How long Quick Look gets to make a still.
const STILL_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

/// Have Quick Look render a still of `path`, at most 1600 pixels on a side.
/// Kept by the file's path and date, so it's made once.
fn still(path: &Path) -> Option<PathBuf> {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    path.hash(&mut hash);
    std::fs::metadata(path).and_then(|m| m.modified()).ok().hash(&mut hash);
    let dir = std::env::temp_dir().join("chat-stills").join(format!("{:016x}", hash.finish()));
    let out = dir.join(format!("{}.png", path.file_name()?.to_string_lossy()));
    if out.exists() {
        return Some(out);
    }
    std::fs::create_dir_all(&dir).ok()?;
    let mut child = std::process::Command::new("qlmanage")
        .args(["-t", "-s", "1600", "-o"])
        .arg(&dir)
        .arg(path)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    // Quick Look can sit on a file it can't read: given up on, so the tab says so.
    let started = std::time::Instant::now();
    while child.try_wait().ok()?.is_none() {
        if started.elapsed() > STILL_WAIT {
            let _ = child.kill();
            let _ = child.wait();
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    out.exists().then_some(out)
}

/// The still's file, or None when none could be made (no Quick Look here).
#[tauri::command]
pub async fn media_still(path: PathBuf) -> Option<PathBuf> {
    tokio::task::spawn_blocking(move || still(&path)).await.ok().flatten()
}

/// Open `path` in whatever the system opens it with.
#[tauri::command]
pub fn open_in_default_app(path: PathBuf) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let spawned = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(windows)]
    let spawned = std::process::Command::new("cmd").args(["/C", "start", ""]).arg(&path).spawn();
    #[cfg(not(any(target_os = "macos", windows)))]
    let spawned = std::process::Command::new("xdg-open").arg(&path).spawn();
    spawned.map(|_| ()).map_err(|e| e.to_string())
}
