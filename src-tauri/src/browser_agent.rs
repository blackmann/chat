//! The browser tab as an agent uses it, through the app's tool server: open a
//! page, reload it, look at it, read its console, run a script in it, and the
//! canvas tools. Each thread has a tab of its own once it opens one; until
//! then it borrows the project's last browser tab. Calls come in on a tool
//! thread of their own, so waiting here holds up nothing else.
use crate::browser::{self, Annotation, Browser, PARKED, Rect, Size, crop};
use crate::browser_serve::{local_url, normalize};
use chat_core::canvas;
use chat_core::model::ProjectId;
use chat_core::worktree_tool::{Answer, BrowserCall, BrowserReply};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::{Emitter, Manager};

/// How long a page may take to load before the agent hears it's still loading.
const LOAD_WAIT: Duration = Duration::from_secs(20);
/// How long a script may run.
const RUN_WAIT: Duration = Duration::from_secs(30);
/// Console lines given back at most.
const CONSOLE_SHOWN: usize = 200;
/// Errors listed after a load.
const LOAD_ERRORS: usize = 10;
/// Screenshots are taken this wide at most, in points: enough to read, light to send.
const SCREENSHOT_WIDTH: f64 = 1280.;

pub struct Agent;

impl browser::Tools for Agent {
    fn call(&self, app: &crate::state::App, thread: usize, call: BrowserCall, answer: Answer) {
        let reply = match browser::get() {
            Some(b) => run(b, app, thread, call),
            None => BrowserReply::error("The browser isn't up yet."),
        };
        let _ = answer.send(reply);
    }
}

/// What a page has to say after loading: where it is, its title, and its errors.
pub fn load_report(url: &str, title: &str, console: &[(String, String)]) -> String {
    let mut text = format!("Loaded {url}");
    if !title.trim().is_empty() {
        text.push_str(&format!(" (“{}”)", title.trim()));
    }
    text.push('.');
    let errors: Vec<&str> = console.iter().filter(|(level, _)| level == "error").map(|(_, t)| t.as_str()).collect();
    if !errors.is_empty() {
        text.push_str(&format!("\n\n{} console error{}:", errors.len(), if errors.len() == 1 { "" } else { "s" }));
        for error in errors.iter().take(LOAD_ERRORS) {
            text.push_str(&format!("\n- {error}"));
        }
    }
    text
}

/// The console as the agent reads it, one line per entry.
pub fn console_text(lines: &[(String, String)], errors_only: bool) -> String {
    let shown: Vec<String> = lines.iter().filter(|(level, _)| !errors_only || level == "error").map(|(level, text)| format!("[{level}] {text}")).collect();
    if shown.is_empty() {
        return if errors_only { "No console errors since the page loaded." } else { "No console output since the page loaded." }.into();
    }
    let skipped = shown.len().saturating_sub(CONSOLE_SHOWN);
    let mut text = shown[skipped..].join("\n");
    if skipped > 0 {
        text = format!("({skipped} earlier lines left out)\n{text}");
    }
    text
}

/// Find an element for a screenshot: scroll it into view and say where it is.
fn locate_script(selector: &str) -> String {
    let selector = serde_json::to_string(selector).unwrap_or_default();
    format!(
        "const el = document.querySelector({selector});
         if (!el) throw new Error('Nothing matches ' + {selector});
         el.scrollIntoView({{block: 'center', inline: 'center'}});
         await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
         const r = el.getBoundingClientRect();
         return {{x: r.left, y: r.top, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight}};"
    )
}

#[derive(serde::Deserialize)]
struct Located {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    vw: f64,
    vh: f64,
}

/// The thread's project: its id, main folder and folders.
struct Where {
    project: ProjectId,
    root: Option<PathBuf>,
    roots: Vec<PathBuf>,
}

fn place_of(app: &crate::state::App, thread: usize) -> Option<Where> {
    app.with(|c| {
        let (p, _) = c.thread_at(thread)?;
        let project = &c.projects[p];
        Some(Where { project: project.id, root: project.path.clone(), roots: project.roots() })
    })
}

/// The page a thread's agent works with: its own tab, or else the project's last.
fn agent_page(b: &Browser, thread: usize, project: ProjectId) -> Option<u64> {
    let own = b.agent_pages.lock().unwrap_or_else(|e| e.into_inner()).get(&thread).copied();
    own.filter(|id| b.with(*id, |_| ()).is_some()).or_else(|| b.last_of_project(project))
}

/// A new tab for the thread's agent, in the main window: brought forward only
/// when that thread is the one showing there, so it never takes the screen
/// from other work.
fn new_agent_page(b: &Arc<Browser>, app: &crate::state::App, thread: usize, at: &Where, url: &str) -> Result<u64, String> {
    let window = crate::state::MAIN;
    if b.handle.get_window(window).is_none() {
        return Err("The app has no window open.".into());
    }
    let showing = app.with(|c| c.windows.get(window).is_some_and(|w| w.project == Some(at.project) && w.thread == Some(thread)));
    let id = b.open(window, Some(at.project), at.root.clone(), at.roots.clone(), url, true, PARKED).map_err(|why| format!("Couldn't open a browser tab: {why}"))?;
    b.agent_pages.lock().unwrap_or_else(|e| e.into_inner()).insert(thread, id);
    let _ = b.handle.emit_to(
        tauri::EventTarget::webview(crate::window::ui_label(window)),
        "browser_tab",
        serde_json::json!({ "page": id, "project": at.project, "show": showing }),
    );
    Ok(id)
}

/// Load `url` in the thread's tab, or a new one: the page it's in.
fn agent_open(b: &Arc<Browser>, app: &crate::state::App, thread: usize, at: &Where, url: &str, new_tab: bool) -> Result<u64, String> {
    match agent_page(b, thread, at.project).filter(|_| !new_tab) {
        Some(id) => {
            // Taken as this thread's own from now on.
            b.agent_pages.lock().unwrap_or_else(|e| e.into_inner()).insert(thread, id);
            b.load(id, url);
            Ok(id)
        }
        None => new_agent_page(b, app, thread, at, url),
    }
}

fn wait_loaded(b: &Browser, id: u64) -> bool {
    b.loaded(id).recv_timeout(LOAD_WAIT).is_ok()
}

fn run_script(b: &Browser, id: u64, script: &str, limit: Duration) -> Result<(bool, String), String> {
    b.run(id, script).recv_timeout(limit).map_err(|e| match e {
        std::sync::mpsc::RecvTimeoutError::Timeout => format!("No result after {}s: the script didn't parse, or never finished.", limit.as_secs()),
        std::sync::mpsc::RecvTimeoutError::Disconnected => "The page went away before the script finished.".to_string(),
    })
}

/// A picture of a page, or of `rect` in it, as the agent receives it.
fn picture_reply(b: &Browser, id: u64, rect: Option<Rect>, width: Option<f64>, text: String) -> BrowserReply {
    match b.picture(id, rect, width).recv_timeout(LOAD_WAIT) {
        Ok(Some(png)) => {
            use base64::Engine;
            BrowserReply { text, image: Some(base64::engine::general_purpose::STANDARD.encode(png)), error: false }
        }
        _ => BrowserReply::error("Couldn't take a picture of the page."),
    }
}

fn run(b: &Arc<Browser>, app: &crate::state::App, thread: usize, call: BrowserCall) -> BrowserReply {
    let Some(at) = place_of(app, thread) else { return BrowserReply::error("This thread isn't in the app anymore.") };
    if matches!(call, BrowserCall::CanvasCreate { .. } | BrowserCall::CanvasOpen { .. } | BrowserCall::CanvasScreenshot { .. }) {
        return canvas_call(b, app, thread, &at, call);
    }
    let id = match &call {
        BrowserCall::Open { url, new_tab } => {
            let url = normalize(url, at.root.as_deref());
            match agent_open(b, app, thread, &at, &url, *new_tab) {
                Ok(id) => id,
                Err(why) => return BrowserReply::error(why),
            }
        }
        _ => match agent_page(b, thread, at.project) {
            Some(id) => id,
            None => return BrowserReply::error("No page is open; use browser_open first."),
        },
    };
    match call {
        BrowserCall::Open { .. } | BrowserCall::Reload => {
            if matches!(call, BrowserCall::Reload) {
                b.reload(id);
            }
            let finished = wait_loaded(b, id);
            // WebKit may tell the title after the load: ask the page.
            if finished && let Ok((true, title)) = run_script(b, id, "return document.title", Duration::from_secs(2)) {
                b.with(id, |p| p.title = serde_json::from_str::<String>(&title).unwrap_or(title));
            }
            let report = b.with(id, |p| load_report(&p.url, &p.title, &p.console.iter().cloned().collect::<Vec<_>>())).unwrap_or_default();
            if finished { BrowserReply::text(report) } else { BrowserReply::text(format!("Still loading after {}s. {report}", LOAD_WAIT.as_secs())) }
        }
        BrowserCall::Console { errors_only, clear } => {
            let lines = b
                .with(id, |p| {
                    let lines: Vec<(String, String)> = p.console.iter().cloned().collect();
                    if clear {
                        p.console.clear();
                    }
                    lines
                })
                .unwrap_or_default();
            BrowserReply::text(console_text(&lines, errors_only))
        }
        BrowserCall::Eval { script } => match run_script(b, id, &script, RUN_WAIT) {
            Ok((true, value)) => BrowserReply::text(value),
            Ok((false, error)) => BrowserReply::error(format!("The script threw: {error}")),
            Err(why) => BrowserReply::error(why),
        },
        BrowserCall::Screenshot { selector } => {
            let (rect, what) = match &selector {
                None => (None, "the page".to_string()),
                Some(selector) => match run_script(b, id, &locate_script(selector), RUN_WAIT) {
                    Ok((true, json)) => match serde_json::from_str::<Located>(&json) {
                        Ok(at) => {
                            let a = Annotation { rect: Rect { x: at.x, y: at.y, width: at.width, height: at.height }, viewport: Size { width: at.vw, height: at.vh }, ..Default::default() };
                            (Some(crop(&a)), format!("`{selector}` ({:.0}×{:.0})", at.width, at.height))
                        }
                        Err(_) => return BrowserReply::error("Couldn't tell where the element is."),
                    },
                    Ok((false, error)) => return BrowserReply::error(error),
                    Err(_) => return BrowserReply::error("Couldn't find the element in time."),
                },
            };
            // The whole view is scaled down to save the agent's context; an element is kept sharp.
            // The page's own width: a preset's screen may be drawn scaled down.
            let width = match rect {
                None => b.with(id, |p| p.size.0).filter(|w| *w > 1.).map(|w| w.min(SCREENSHOT_WIDTH)),
                Some(_) => None,
            };
            let url = b.with(id, |p| p.url.clone()).unwrap_or_default();
            picture_reply(b, id, rect, width, format!("Screenshot of {what} at {url}."))
        }
        BrowserCall::CanvasCreate { .. } | BrowserCall::CanvasOpen { .. } | BrowserCall::CanvasScreenshot { .. } => BrowserReply::error("Not a page call."),
    }
}

/// The canvas tools: make a canvas, open one, picture one.
fn canvas_call(b: &Arc<Browser>, app: &crate::state::App, thread: usize, at: &Where, call: BrowserCall) -> BrowserReply {
    let Some(root) = at.root.clone() else { return BrowserReply::error("This thread's project has no folder for a canvas.") };
    // In the project, `/`-separated; a canvas found from the page is resolved, so the project is compared resolved too.
    let resolved = dunce::canonicalize(&root).ok();
    let shown_as = |dir: &Path| {
        let inside = dir.strip_prefix(&root).ok().or_else(|| dir.strip_prefix(resolved.as_deref()?).ok());
        match inside {
            Some(rel) => rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"),
            None => dir.display().to_string(),
        }
    };
    let find = |which: &str| {
        canvas::find(&root, which).ok_or_else(|| {
            let names: Vec<String> = canvas::list(&root).into_iter().map(|(folder, _)| folder).collect();
            if names.is_empty() {
                format!("There's no canvas {which:?} in this project, nor any other; use canvas_create.")
            } else {
                format!("There's no canvas {which:?}. This project's canvases: {}.", names.join(", "))
            }
        })
    };
    match call {
        BrowserCall::CanvasCreate { name, platform } => {
            let platform = if platform == "web" { canvas::Platform::Web } else { canvas::Platform::Mobile };
            let dir = match canvas::create(&root, &name, platform) {
                Ok(dir) => dir,
                Err(e) => return BrowserReply::error(format!("Couldn't make the canvas: {e}")),
            };
            let url = local_url(&dir) + "/";
            let id = match agent_open(b, app, thread, at, &url, false) {
                Ok(id) => id,
                Err(why) => return BrowserReply::error(why),
            };
            let about = canvas::describe(&dir, &shown_as(&dir));
            wait_loaded(b, id);
            BrowserReply::text(format!("Made the canvas; it's open beside the chat.\n\n{about}\n\nFollow this framework for everything on it:\n\n{}", canvas::RULES))
        }
        BrowserCall::CanvasOpen { canvas: which } => {
            let dir = match find(&which) {
                Ok(dir) => dir,
                Err(why) => return BrowserReply::error(why),
            };
            let url = local_url(&dir) + "/";
            let id = match agent_open(b, app, thread, at, &url, false) {
                Ok(id) => id,
                Err(why) => return BrowserReply::error(why),
            };
            wait_loaded(b, id);
            // Described once it's open, so it's as current as what the user sees.
            BrowserReply::text(canvas::describe(&dir, &shown_as(&dir)))
        }
        BrowserCall::CanvasScreenshot { canvas: which, artboard } => {
            let open = agent_page(b, thread, at.project);
            let dir = match which {
                Some(which) => find(&which),
                None => open
                    .and_then(|id| b.with(id, |p| p.canvas.as_ref().map(|c| c.dir.clone())).flatten())
                    .ok_or_else(|| "No canvas is open in this thread's browser tab; say which canvas.".to_string()),
            };
            let dir = match dir {
                Ok(dir) => dunce::canonicalize(&dir).unwrap_or(dir),
                Err(why) => return BrowserReply::error(why),
            };
            match artboard {
                Some(id) => {
                    let board = match canvas::load(&dir) {
                        Ok(c) => c,
                        Err(why) => return BrowserReply::error(why),
                    };
                    let Some(a) = board.artboards.iter().find(|a| a.id == id) else {
                        let ids: Vec<&str> = board.artboards.iter().map(|a| a.id.as_str()).collect();
                        return BrowserReply::error(format!("There's no artboard {id:?}; this canvas has {}.", ids.join(", ")));
                    };
                    let Some(file) = canvas::inside(&dir, &a.file).filter(|f| f.is_file()) else {
                        return BrowserReply::error(format!("{} doesn't exist yet.", a.file));
                    };
                    let frame = board.frame_of(a);
                    let what = format!("{} ({}, {}×{})", a.name, frame.name, frame.width, frame.height);
                    // A page that's never shown, laid out at exactly its frame's size.
                    let page = match b.open(crate::state::MAIN, Some(at.project), at.root.clone(), at.roots.clone(), &local_url(&file), false, (frame.width, frame.height)) {
                        Ok(page) => page,
                        Err(why) => return BrowserReply::error(format!("Couldn't render the screen: {why}")),
                    };
                    wait_loaded(b, page);
                    // Fonts and styles settle after the load.
                    std::thread::sleep(Duration::from_millis(300));
                    let reply = picture_reply(b, page, None, Some(frame.width), format!("Screenshot of {what}."));
                    b.close(page);
                    reply
                }
                None => {
                    let url = local_url(&dir) + "/";
                    let showing = open.filter(|id| b.with(*id, |p| p.canvas.as_ref().is_some_and(|c| c.dir == dir)) == Some(true));
                    let id = match showing {
                        Some(id) => id,
                        None => match agent_open(b, app, thread, at, &url, false) {
                            Ok(id) => id,
                            Err(why) => return BrowserReply::error(why),
                        },
                    };
                    wait_loaded(b, id);
                    // The whole board in view, screens loaded and arrows drawn.
                    std::thread::sleep(Duration::from_millis(600));
                    let _ = run_script(b, id, "document.getElementById('fit')?.click(); await new Promise((r) => setTimeout(r, 300)); return 1", RUN_WAIT);
                    let width = b.with(id, |p| p.size.0).filter(|w| *w > 1.).map(|w| w.min(SCREENSHOT_WIDTH));
                    picture_reply(b, id, None, width, format!("Screenshot of the board of {}.", shown_as(&dir)))
                }
            }
        }
        _ => BrowserReply::error("Not a canvas call."),
    }
}

#[cfg(test)]
mod tests {
    use super::{console_text, load_report};

    #[test]
    fn reads_out_the_console() {
        let lines = vec![("log".to_string(), "ready".to_string()), ("error".to_string(), "boom".to_string())];
        assert_eq!(console_text(&lines, false), "[log] ready\n[error] boom");
        assert_eq!(console_text(&lines, true), "[error] boom");
        assert_eq!(console_text(&[], true), "No console errors since the page loaded.");
        let many: Vec<_> = (0..205).map(|n| ("log".to_string(), n.to_string())).collect();
        assert!(console_text(&many, false).starts_with("(5 earlier lines left out)\n[log] 5\n"));
    }

    #[test]
    fn reports_a_load() {
        let errors: Vec<_> = (0..12).map(|n| ("error".to_string(), format!("e{n}"))).collect();
        let report = load_report("http://localhost:3000/", " Home ", &errors);
        assert!(report.starts_with("Loaded http://localhost:3000/ (“Home”).\n\n12 console errors:\n- e0"));
        assert!(report.contains("- e9") && !report.contains("- e10"));
        assert_eq!(load_report("about:blank", "", &[]), "Loaded about:blank.");
    }
}
