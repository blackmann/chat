//! Working on Chat in Chat: when one of the projects is Chat's own repository,
//! a button on the rail builds and installs it, then restarts into the new build.
use super::*;
use gpui_component::IconName;
use std::process::{Command, Stdio};

/// Chat's own repository, as its `origin` remote names it (SSH or HTTPS).
const ORIGINS: &[&str] = &["github.com:blackmann/chat", "github.com/blackmann/chat"];

/// Whether `folder` is a checkout of Chat itself. Only on the Mac, which the
/// install script builds for.
fn is_own_repo(folder: &Path) -> bool {
    if !cfg!(target_os = "macos") {
        return false;
    }
    let Ok(out) = Command::new("git").arg("-C").arg(folder).args(["remote", "get-url", "origin"]).output() else { return false };
    if !out.status.success() {
        return false;
    }
    let url = String::from_utf8_lossy(&out.stdout);
    let url = url.trim().trim_end_matches('/');
    let url = url.strip_suffix(".git").unwrap_or(url);
    ORIGINS.iter().any(|o| url.ends_with(o)) && folder.join("scripts/install-app.sh").is_file()
}

/// Where the install script puts the app, as it decides it.
fn installed_app() -> PathBuf {
    std::env::var_os("CHAT_INSTALL_DIR").map_or_else(|| PathBuf::from("/Applications"), PathBuf::from).join("Chat.app")
}

/// The script's output, cut to its last lines: errors come at the end.
fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.trim_end().lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

impl Workspace {
    /// Look for Chat's own repository among the projects, off the main thread.
    pub(super) fn find_own_repo(&mut self, cx: &mut Context<Self>) {
        let folders: Vec<PathBuf> = self.projects.iter().filter_map(|p| p.path.clone()).collect();
        cx.spawn(async move |this, cx| {
            let found = cx.background_executor().spawn(async move { folders.into_iter().find(|f| is_own_repo(f)) }).await;
            let _ = this.update(cx, |s, cx| {
                s.own_repo = found;
                cx.notify();
            });
        })
        .detach();
    }

    /// Build and install Chat from its repository, then quit and open the new
    /// build: at once when no turn is running, else when the last one ends.
    pub(super) fn install_and_restart(&mut self, cx: &mut Context<Self>) {
        let Some(repo) = self.own_repo.clone() else { return };
        if self.installing {
            return;
        }
        // A build already waiting on turns: a second click stops waiting.
        if self.restart_pending {
            return self.restart(cx);
        }
        self.installing = true;
        cx.notify();
        cx.spawn(async move |this, cx| {
            let built = cx
                .background_executor()
                .spawn(async move {
                    let mut cmd = Command::new(repo.join("scripts/install-app.sh"));
                    cmd.current_dir(&repo).stdin(Stdio::null());
                    // cargo lives on the shell's PATH, not the bare one an app from the Dock starts with.
                    if let Some(path) = crate::agent::shell_path() {
                        cmd.env("PATH", path);
                    }
                    match cmd.output() {
                        Ok(out) if out.status.success() => Ok(()),
                        Ok(out) => {
                            let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
                            Err(tail(&text, 6))
                        }
                        Err(e) => Err(e.to_string()),
                    }
                })
                .await;
            let _ = this.update(cx, |s, cx| {
                s.installing = false;
                cx.notify();
                if let Err(e) = built {
                    s.show_toast("Couldn't install Chat", Some(e.into()), None, cx);
                    return;
                }
                // Restarting would cut short the turns still running: wait for the last one.
                if s.any_thread_busy() {
                    s.restart_pending = true;
                    s.show_toast("Installed the new build", Some("Chat restarts once the last turn ends.".into()), None, cx);
                    return;
                }
                s.restart(cx);
            });
        })
        .detach();
    }

    fn any_thread_busy(&self) -> bool {
        self.projects.iter().flat_map(|p| &p.threads).any(|t| t.state.busy())
    }

    /// The restart a build left waiting on running turns, once none is left.
    pub(super) fn restart_when_idle(&mut self, cx: &mut Context<Self>) {
        if self.restart_pending && !self.any_thread_busy() {
            self.restart(cx);
        }
    }

    /// Quit and open the installed build.
    fn restart(&mut self, cx: &mut Context<Self>) {
        self.restart_pending = false;
        cx.notify();
        // Edits left for ⌘ S would be lost: keep this build running for them.
        if self.edits.keys().any(|p| self.needs_asking(p)) {
            self.show_toast(
                "Installed the new build",
                Some("Save or close your unsaved files, then quit and reopen Chat to use it.".into()),
                None,
                cx,
            );
            return;
        }
        self.save_all_edits(cx);
        // Open the new build once this one has gone.
        let script = "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; open \"$2\"";
        let reopen = Command::new("sh")
            .args(["-c", script, "sh", &std::process::id().to_string()])
            .arg(installed_app())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn();
        match reopen {
            Ok(waiting) => {
                // Quitting stops what the app started: not this.
                crate::reap::spare(waiting.id());
                cx.quit()
            }
            Err(e) => self.show_toast("Installed, but couldn't restart", Some(e.to_string().into()), None, cx),
        }
    }

    /// The rail's button for it, when a project is Chat's own repository.
    pub(super) fn install_button(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        self.own_repo.as_ref()?;
        let colors = palette(cx);
        let cap = super::chrome::Cap::Top;
        if self.installing {
            // The loader turns while the build runs.
            let button = div().with_animation("install-spin", Animation::new(Duration::from_secs(1)).repeat(), move |d, t| {
                let glyph = gpui_component::Icon::new(IconName::LoaderCircle).rotate(percentage(t));
                d.child(super::chrome::rail_button(colors, "install-restart", glyph, true, 0, Some("Building and installing…"), cap))
            });
            return Some(button.into_any_element());
        }
        let (lit, tip) = if self.restart_pending {
            (true, "Installed: restarts once the last turn ends. Click to restart now")
        } else {
            (false, "Build, install and restart Chat")
        };
        let button = super::chrome::rail_button(colors, "install-restart", IconName::ArrowDown, lit, 0, Some(tip), cap)
            .on_click(cx.listener(|s, _, _, cx| s.install_and_restart(cx)));
        Some(button.into_any_element())
    }
}

#[cfg(test)]
mod tests {
    use super::tail;

    #[test]
    fn keeps_the_last_lines() {
        assert_eq!(tail("a\nb\nc\nd\n", 2), "c\nd");
        assert_eq!(tail("only", 6), "only");
    }
}
