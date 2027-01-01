//! Stamps the build with the commit it was made from, as `CHAT_COMMIT`, so the
//! install button can tell when the repository has moved past it. Empty when
//! built outside a Git checkout. `tauri dev` gets a greyscale icon, to tell it
//! from the installed app in the Dock.
use serde_json::{Value, json};
use std::process::Command;

fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_string()).filter(|s| !s.is_empty())
}

fn main() {
    let commit = git(&["rev-parse", "HEAD"]).unwrap_or_default();
    println!("cargo:rustc-env=CHAT_COMMIT={commit}");

    // Build again when HEAD moves: a checkout changes HEAD, a commit the
    // branch's ref (loose, or packed away). A path that doesn't exist would
    // rebuild every time, so only existing ones are watched.
    let mut watched = vec![git(&["rev-parse", "--git-path", "HEAD"]), git(&["rev-parse", "--git-path", "packed-refs"])];
    if let Some(branch) = git(&["symbolic-ref", "-q", "HEAD"]) {
        watched.push(git(&["rev-parse", "--git-path", &branch]));
    }
    for path in watched.into_iter().flatten() {
        if std::path::Path::new(&path).exists() {
            println!("cargo:rerun-if-changed={path}");
        }
    }

    if tauri_build::is_dev() && std::path::Path::new("icons/icon-dev.icns").exists() {
        let mut config: Value = std::env::var("TAURI_CONFIG").ok().and_then(|config| serde_json::from_str(&config).ok()).unwrap_or_else(|| json!({}));
        config["bundle"]["icon"] = json!(["icons/icon-dev.icns", "icons/icon-dev.png"]);
        println!("cargo:rustc-env=TAURI_CONFIG={config}");
    }
    tauri_build::build()
}
