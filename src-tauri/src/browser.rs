//! The browser tab's pages: one child webview per browser tab, under the
//! interface (which stays on top and lets clicks through its hole, see
//! layers.rs). A page is laid where the interface says its pane is, hidden
//! (and parked out of sight) while its tab isn't showing, and laid out at a
//! screen preset's true size and drawn scaled down when the pane is smaller.
//! A script loaded into every page (assets/browser.js) reports back: console
//! output, moves, annotations, a script's result, a canvas's edits.
//!
//! Agents' browser and canvas tools (`browser_*`, `canvas_*`) are answered by
//! whatever implements [`Tools`] on the app's state: [`NotReady`] until
//! browser_agent.rs's is set.
use crate::browser_serve::{self as serve, Allowed};
use chat_core::canvas::{self, Platform};
use chat_core::model::ProjectId;
use chat_core::worktree_tool::{Answer, BrowserCall, BrowserReply};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl, webview::WebviewBuilder};

pub trait Tools: Send + Sync + 'static {
    /// Answer `call` from the agent of thread `thread` (in-memory id) on
    /// `answer`, now or later. Called without the state's lock held.
    fn call(&self, app: &crate::state::App, thread: usize, call: BrowserCall, answer: Answer);
}

/// What answers before the browser is built.
pub struct NotReady;

impl Tools for NotReady {
    fn call(&self, _: &crate::state::App, _: usize, _: BrowserCall, answer: Answer) {
        let _ = answer.send(BrowserReply::error("browser not ready"));
    }
}

/// Console lines kept per page, for the agent to read.
pub const CONSOLE_LINES: usize = 500;
/// The script every page gets, before its own: how it reaches the app, then the bridge.
const BRIDGE: &str = include_str!("../assets/browser.js");
#[cfg(target_os = "macos")]
const POST: &str = "window.__chatPost = (m) => { try { window.webkit.messageHandlers.chatPage.postMessage(m); } catch (_) {} };\n";
#[cfg(not(target_os = "macos"))]
const POST: &str = "window.__chatPost = (m) => { try { window.chrome.webview.postMessage(m); } catch (_) {} };\n";
/// Saves come in bursts: how long to let one settle before reloading.
const SETTLE: Duration = Duration::from_millis(150);
/// When to look again for files a page loaded after it finished loading.
const LATE_LOADS: Duration = Duration::from_secs(2);
/// A page never shown in a tab is laid out at a desktop's size, out of sight.
pub const PARKED: (f64, f64) = (1280., 800.);

// ── Screen sizes ────────────────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Device {
    Desktop,
    Tablet,
    Phone,
}

/// A screen to check a page on: laid out at its size in CSS pixels, scaled
/// down to fit the pane when the pane is smaller.
#[derive(Clone, Copy, PartialEq, Debug, serde::Serialize)]
pub struct Preset {
    pub name: &'static str,
    pub width: f64,
    pub height: f64,
    pub device: Device,
}

const fn preset(name: &'static str, width: f64, height: f64, device: Device) -> Preset {
    Preset { name, width, height, device }
}

/// The screens the toolbar offers, upright as they're usually held.
pub const PRESETS: &[Preset] = &[
    preset("Full HD", 1920., 1080., Device::Desktop),
    preset("Laptop", 1440., 900., Device::Desktop),
    preset("Small laptop", 1280., 800., Device::Desktop),
    preset("iPad Pro 11″", 834., 1194., Device::Tablet),
    preset("iPad mini", 744., 1133., Device::Tablet),
    preset("iPhone 16 Pro Max", 440., 956., Device::Phone),
    preset("iPhone 16 Pro", 402., 874., Device::Phone),
    preset("iPhone SE", 375., 667., Device::Phone),
    preset("Pixel 8", 412., 915., Device::Phone),
];

/// How a page is laid out: filling the pane, or at a preset's size.
#[derive(Clone, Copy, PartialEq, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct Viewport {
    /// Into `PRESETS`; none fills the pane.
    pub preset: Option<usize>,
    /// Turned on its side: width and height swapped.
    #[serde(default)]
    pub rotated: bool,
}

impl Viewport {
    pub fn preset(self) -> Option<&'static Preset> {
        self.preset.and_then(|i| PRESETS.get(i))
    }
    /// The size the page is laid out at, in CSS pixels.
    pub fn size(self) -> Option<(f64, f64)> {
        self.preset().map(|p| if self.rotated { (p.height, p.width) } else { (p.width, p.height) })
    }
    /// How far the page is scaled to fit `room`: never up.
    pub fn zoom(self, room: (f64, f64)) -> f64 {
        match self.size() {
            Some((w, h)) if room.0 > 1. && room.1 > 1. => (room.0 / w).min(room.1 / h).min(1.),
            _ => 1.,
        }
    }
    pub fn label(self, zoom: f64) -> String {
        match self.size() {
            None => "Fit".into(),
            Some((w, h)) if zoom < 0.995 => format!("{w:.0}×{h:.0} · {:.0}%", zoom * 100.),
            Some((w, h)) => format!("{w:.0}×{h:.0}"),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Room left around a preset's screen in the pane.
pub const SCREEN_MARGIN: f64 = 12.;

/// Where a page goes in its pane, and how it's drawn.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Layout {
    /// Where the page shows, in the interface's CSS pixels.
    pub page: Rect,
    /// A preset's screen, edged: the page inside its 1px border.
    pub frame: Option<Rect>,
    /// The page's own size in CSS pixels: `page` at 100%, a preset's at any zoom.
    pub size: (f64, f64),
    pub zoom: f64,
    pub label: String,
}

/// Lay a page out in `pane`: filling it (short of the dividers on its edges),
/// or at a preset's size, scaled to fit with a margin, centred, edged.
pub fn layout(viewport: Viewport, pane: Rect) -> Layout {
    match viewport.size() {
        None => {
            let page = Rect { x: pane.x + 1., y: pane.y, width: (pane.width - 2.).max(0.), height: pane.height.max(0.) };
            Layout { page, frame: None, size: (page.width, page.height), zoom: 1., label: viewport.label(1.) }
        }
        Some((w, h)) => {
            let room = (pane.width - 2. * SCREEN_MARGIN - 2., pane.height - 2. * SCREEN_MARGIN - 2.);
            let zoom = viewport.zoom(room);
            let (bw, bh) = ((w * zoom).floor() + 2., (h * zoom).floor() + 2.);
            let frame = Rect { x: pane.x + ((pane.width - bw) / 2.).max(SCREEN_MARGIN), y: pane.y + SCREEN_MARGIN, width: bw, height: bh };
            let page = Rect { x: frame.x + 1., y: frame.y + 1., width: bw - 2., height: bh - 2. };
            Layout { page, frame: Some(frame), size: (w, h), zoom, label: viewport.label(zoom) }
        }
    }
}

// ── What pages say ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Default, serde::Deserialize, serde::Serialize)]
pub struct Size {
    pub width: f64,
    pub height: f64,
}

/// A canvas screen an annotation is in.
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize, serde::Serialize)]
pub struct Screen {
    pub canvas: String,
    pub artboard: String,
    pub name: String,
    /// Its file, relative to the canvas folder.
    pub file: String,
}

/// An element picked in the page and what was said about it.
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize, serde::Serialize)]
pub struct Annotation {
    /// The page's own number for it, to find its pin again.
    pub id: u64,
    pub comment: String,
    pub selector: String,
    pub html: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub styles: std::collections::BTreeMap<String, String>,
    /// Where a dev build says it was written.
    pub source: Option<String>,
    /// Where it is in the viewport, in CSS pixels: on a canvas, in its screen.
    pub rect: Rect,
    pub viewport: Size,
    pub url: String,
    #[serde(default)]
    pub title: String,
    /// On a canvas: what to picture, in the board's own viewport, and how far the board is zoomed.
    #[serde(default)]
    pub crop: Option<Rect>,
    #[serde(default)]
    pub zoom: Option<f64>,
    #[serde(default)]
    pub screen: Option<Screen>,
    /// Send the message as soon as this is in it.
    #[serde(default)]
    pub send: bool,
    /// `area` (dragged out) or `screen` (a canvas screen as a whole), when it isn't one element.
    #[serde(default)]
    pub scope: Option<String>,
}

/// What a page's script reports.
#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PageMessage {
    Console { level: String, text: String },
    Annotation(Annotation),
    /// A pin's comment was changed in the page.
    AnnotationEdit { id: u64, comment: String },
    /// A pin was taken out in the page.
    AnnotationRemove { id: u64 },
    /// Escape in the page ended annotating.
    AnnotateOff,
    /// A canvas's own annotate button started it.
    AnnotateOn,
    /// What an agent's script returned (`ok`) or threw.
    Result { id: u64, ok: bool, value: String },
    /// A change made on a canvas's board: platform or frames.
    CanvasEdit { change: canvas::Edit },
    /// The address changed with no page load: a router's push, a hash.
    Moved,
}

/// An annotation the app has taken, with its picture: the `n`th in the message.
#[derive(Debug, Clone, serde::Serialize)]
pub struct Note {
    pub annotation: Annotation,
    pub image: Option<PathBuf>,
    pub n: usize,
}

// ── Pages ───────────────────────────────────────────────────────────────────

/// What the interface shows of a page (event `page`, command `page_state`).
#[derive(Debug, Clone, serde::Serialize)]
pub struct PageView {
    pub id: u64,
    pub url: String,
    pub title: String,
    pub loading: bool,
    /// Annotations in the message being written.
    pub notes: usize,
    pub annotating: bool,
    /// The canvas it shows, if it shows one: no address bar then.
    pub canvas: Option<CanvasInfo>,
    pub viewport: Viewport,
    pub label: String,
    pub device: Option<Device>,
    pub project: Option<ProjectId>,
    /// Why it couldn't open, if it couldn't.
    pub error: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct CanvasInfo {
    pub dir: PathBuf,
    pub platform: Option<Platform>,
}

pub struct Page {
    pub id: u64,
    pub label: String,
    pub window: String,
    pub webview: Option<Webview>,
    pub project: Option<ProjectId>,
    /// The folder typed paths are read against.
    pub root: Option<PathBuf>,
    pub url: String,
    pub title: String,
    pub loading: bool,
    pub console: VecDeque<(String, String)>,
    pub allowed: Allowed,
    pub viewport: Viewport,
    pub zoom: f64,
    /// The page's CSS size as last laid out.
    pub size: (f64, f64),
    pub shown: bool,
    /// In a tab (not an agent's page pictured out of sight).
    pub tab: bool,
    pub annotating: bool,
    pub notes: usize,
    /// Annotations in the message, so a pin changed in the page can find its chip.
    pub kept: Vec<Note>,
    pub canvas: Option<CanvasInfo>,
    pub error: Option<String>,
    waiting: Vec<mpsc::Sender<()>>,
    results: HashMap<u64, mpsc::Sender<(bool, String)>>,
    next_run: u64,
    watcher: Option<notify::RecommendedWatcher>,
    watched: HashSet<PathBuf>,
    /// When it was last shown or opened, for "the project's last tab".
    pub touched: u64,
}

impl Page {
    fn view(&self) -> PageView {
        PageView {
            id: self.id,
            url: self.url.clone(),
            title: self.title.clone(),
            loading: self.loading,
            notes: self.notes,
            annotating: self.annotating,
            canvas: self.canvas.clone(),
            viewport: self.viewport,
            label: self.viewport.label(self.zoom),
            device: self.viewport.preset().map(|p| p.device),
            project: self.project,
            error: self.error.clone(),
        }
    }
}

fn read_canvas(url: &str) -> Option<CanvasInfo> {
    let dir = serve::canvas_dir(url)?;
    let platform = canvas::load(&dir).ok().map(|c| c.platform);
    Some(CanvasInfo { dir, platform })
}

/// All the windows' pages.
pub struct Browser {
    pub handle: AppHandle,
    pages: Mutex<HashMap<u64, Page>>,
    next: AtomicU64,
    clock: AtomicU64,
    /// The page each thread's agent works with, once it has one.
    pub agent_pages: Mutex<HashMap<usize, u64>>,
}

static BROWSER: OnceLock<Arc<Browser>> = OnceLock::new();

/// The browser, once [`init`] has made it.
pub fn get() -> Option<&'static Arc<Browser>> {
    BROWSER.get()
}

/// Make the browser and let it answer agents' tools.
pub fn init(handle: &AppHandle, app: &crate::state::App) {
    let browser = Arc::new(Browser { handle: handle.clone(), pages: Mutex::default(), next: AtomicU64::new(1), clock: AtomicU64::new(1), agent_pages: Mutex::default() });
    let _ = BROWSER.set(browser);
    *app.0.browser.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(crate::browser_agent::Agent);
}

/// Serve `chat://files/…` to the page webview that asked.
pub fn serve_scheme<R: tauri::Runtime>(ctx: tauri::UriSchemeContext<'_, R>, request: tauri::http::Request<Vec<u8>>, responder: tauri::UriSchemeResponder) {
    let label = ctx.webview_label().to_string();
    std::thread::spawn(move || responder.respond(serve::serve_for(&label, request)));
}

/// Page webviews can reach Tauri's IPC (it's in every webview it makes), and
/// `chat://` counts as the app's own origin: their commands are refused.
pub fn is_page(label: &str) -> bool {
    label.starts_with("page-")
}

impl Browser {
    pub fn with<R>(&self, id: u64, f: impl FnOnce(&mut Page) -> R) -> Option<R> {
        self.pages.lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id).map(f)
    }

    fn all<R>(&self, f: impl FnOnce(&mut HashMap<u64, Page>) -> R) -> R {
        f(&mut self.pages.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn tick(&self) -> u64 {
        self.clock.fetch_add(1, Ordering::Relaxed)
    }

    /// Tell the interface how a page is now.
    pub fn changed(&self, id: u64) {
        if let Some(view) = self.with(id, |p| p.view()) {
            let _ = self.handle.emit("page", view);
        }
    }

    pub fn webview(&self, id: u64) -> Option<Webview> {
        self.with(id, |p| p.webview.clone()).flatten()
    }

    pub fn eval(&self, id: u64, js: &str) {
        if let Some(w) = self.webview(id) {
            let _ = w.eval(js.to_string());
        }
    }

    /// Open a page in window `window`: for a tab (`tab`), or for an agent to
    /// picture out of sight at `parked`. Its local pages may read `roots` and
    /// the folder `url` is in; typed paths are read against `root`. Call it
    /// off the main thread: adding a webview waits on it.
    #[allow(clippy::too_many_arguments)]
    pub fn open(self: &Arc<Self>, window: &str, project: Option<ProjectId>, root: Option<PathBuf>, roots: Vec<PathBuf>, url: &str, tab: bool, parked: (f64, f64)) -> Result<u64, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let label = format!("page-{id}");
        let allowed = Allowed::new(roots);
        allowed.allow_url(url);
        serve::register(&label, allowed.clone());
        let page = Page {
            id,
            label: label.clone(),
            window: window.to_string(),
            webview: None,
            project,
            root,
            url: url.to_string(),
            title: String::new(),
            loading: url != "about:blank",
            console: VecDeque::new(),
            allowed,
            viewport: Viewport::default(),
            zoom: 1.,
            size: parked,
            shown: false,
            tab,
            annotating: false,
            notes: 0,
            kept: Vec::new(),
            canvas: read_canvas(url),
            error: None,
            waiting: Vec::new(),
            results: HashMap::new(),
            next_run: 1,
            watcher: None,
            watched: HashSet::new(),
            touched: self.tick(),
        };
        self.all(|pages| pages.insert(id, page));
        match self.build(id, window, &label, parked) {
            Ok(webview) => {
                self.with(id, |p| p.webview = Some(webview.clone()));
                let target: Option<tauri::Url> = (url != "about:blank").then(|| url.parse().ok()).flatten();
                if let Some(target) = target {
                    let _ = webview.navigate(target);
                }
                Ok(id)
            }
            Err(why) => {
                self.with(id, |p| {
                    p.error = Some(why.clone());
                    p.loading = false;
                });
                self.changed(id);
                Err(why)
            }
        }
    }

    /// The webview, made at about:blank and laid under the interface before
    /// anything loads in it, so its first messages have somewhere to go.
    fn build(self: &Arc<Self>, id: u64, window: &str, label: &str, parked: (f64, f64)) -> Result<Webview, String> {
        let win = self.handle.get_window(window).ok_or_else(|| "The app's window closed before the page opened.".to_string())?;
        let (loads, titles, windows) = (self.clone(), self.clone(), self.clone());
        let builder = WebviewBuilder::new(label, WebviewUrl::External("about:blank".parse().expect("a URL")))
            .initialization_script(format!("{POST}{BRIDGE}"))
            // Drops inside the page are the page's; Finder drops go to the interface by the pointer.
            .disable_drag_drop_handler()
            .accept_first_mouse(true)
            .on_page_load(move |_, payload| {
                let url = payload.url().to_string();
                match payload.event() {
                    tauri::webview::PageLoadEvent::Started => loads.started(id, url),
                    tauri::webview::PageLoadEvent::Finished => loads.finished(id, url),
                }
            })
            .on_document_title_changed(move |_, title| {
                titles.with(id, |p| p.title = title);
                titles.changed(id);
            })
            // A link to a new window opens here instead.
            .on_new_window(move |url, _| {
                let me = windows.clone();
                std::thread::spawn(move || me.load(id, url.as_ref()));
                tauri::webview::NewWindowResponse::Deny
            });
        let webview = win
            .add_child(builder, LogicalPosition::new(-(parked.0 + 100.), 0.), LogicalSize::new(parked.0, parked.1))
            .map_err(|e| e.to_string())?;
        native::adopt(&webview, id, &crate::window::ui_label(window), parked);
        if crate::window::headless() {
            crate::layers::draw_unseen(&webview);
        }
        Ok(webview)
    }

    /// The blank page a webview starts at, while the real one is on its way.
    fn early(&self, id: u64, url: &str) -> bool {
        url == "about:blank" && self.with(id, |p| p.url != "about:blank").unwrap_or(false)
    }

    fn started(self: &Arc<Self>, id: u64, url: String) {
        if self.early(id, &url) {
            return;
        }
        self.with(id, |p| {
            p.loading = true;
            p.allowed.forget_served();
            p.console.clear();
            p.url = url;
        });
        self.changed(id);
    }

    fn finished(self: &Arc<Self>, id: u64, url: String) {
        if self.early(id, &url) {
            return;
        }
        let Some((waiting, canvas, annotating)) = self.with(id, |p| {
            p.loading = false;
            p.canvas = read_canvas(&url);
            p.url = url;
            (std::mem::take(&mut p.waiting), p.canvas.is_some(), p.annotating)
        }) else {
            return;
        };
        for w in waiting {
            let _ = w.send(());
        }
        if canvas {
            let css = serde_json::to_string(&serve::theme()).unwrap_or_default();
            self.eval(id, &format!("window.__canvas && __canvas.theme({css})"));
        }
        // A new page has a new script: pick up where the last one was.
        if annotating {
            self.eval(id, "window.__chat && __chat.annotate(true)");
        }
        self.watch(id);
        self.changed(id);
    }

    /// Go to `url`, leaving the keys where they are.
    pub fn load(&self, id: u64, url: &str) {
        let Some(webview) = self.with(id, |p| {
            p.loading = url != "about:blank";
            p.allowed.allow_url(url);
            p.url = url.to_string();
            p.canvas = read_canvas(url);
            p.webview.clone()
        }) else {
            return;
        };
        if let (Some(webview), Ok(target)) = (webview, url.parse::<tauri::Url>()) {
            let _ = webview.navigate(target);
        }
        self.changed(id);
    }

    /// Reload, so a wait for the load waits for this one.
    pub fn reload(&self, id: u64) {
        let webview = self
            .with(id, |p| {
                p.loading = true;
                p.webview.clone()
            })
            .flatten();
        if let Some(webview) = webview {
            let _ = webview.reload();
        }
        self.changed(id);
    }

    /// Resolves once the page has loaded: at once if it has.
    pub fn loaded(&self, id: u64) -> mpsc::Receiver<()> {
        let (send, loaded) = mpsc::channel();
        self.with(id, |p| {
            if p.loading {
                p.waiting.push(send.clone());
            } else {
                let _ = send.send(());
            }
        });
        loaded
    }

    /// Run the body of an async function in the page: what it returns (`true`)
    /// or throws, as JSON. Never resolves if the script doesn't parse.
    pub fn run(&self, id: u64, script: &str) -> mpsc::Receiver<(bool, String)> {
        let (send, result) = mpsc::channel();
        let Some(n) = self.with(id, |p| {
            let n = p.next_run;
            p.next_run += 1;
            p.results.insert(n, send);
            n
        }) else {
            return result;
        };
        let source = serde_json::to_string(script).unwrap_or_default();
        self.eval(id, &format!("window.__chat && __chat.check({n}, {source})"));
        self.eval(
            id,
            &format!(
                "if (window.__chat) __chat.run({n}, async () => {{\n{script}\n}}); \
                 else window.__chatPost(JSON.stringify({{kind: 'result', id: {n}, ok: false, value: 'The page has no bridge yet.'}}))"
            ),
        );
        result
    }

    /// A PNG of the page, or of `rect` in it (CSS pixels), `width` points wide if given.
    pub fn picture(&self, id: u64, rect: Option<Rect>, width: Option<f64>) -> mpsc::Receiver<Option<Vec<u8>>> {
        let (send, taken) = mpsc::channel();
        match self.webview(id) {
            Some(webview) => native::snapshot(&webview, id, rect, width, move |png| drop(send.send(png))),
            None => drop(send.send(None)),
        }
        taken
    }

    /// Lay the page into its pane (`pane`, in the interface's CSS pixels), or
    /// hide it when there's no pane: hidden, it's parked out of sight too, as
    /// AppKit still hands file drags to a hidden WKWebView under the pointer.
    pub fn place(&self, id: u64, pane: Option<Rect>) -> Option<Layout> {
        let tick = self.tick();
        let (webview, layout, window, size, rezoomed) = self.with(id, |p| {
            let layout = pane.map(|pane| layout(if p.canvas.is_some() { Viewport::default() } else { p.viewport }, pane));
            p.shown = layout.is_some();
            let mut rezoomed = false;
            if let Some(l) = &layout {
                rezoomed = (p.zoom - l.zoom).abs() > 1e-4;
                p.zoom = l.zoom;
                p.size = l.size;
                p.touched = tick;
            }
            (p.webview.clone(), layout, p.window.clone(), p.size, rezoomed)
        })?;
        // The screen-size button says how far it's scaled.
        if rezoomed {
            self.changed(id);
        }
        let webview = webview?;
        match &layout {
            Some(l) => {
                let scale = self.handle.get_window(&window).and_then(|w| w.scale_factor().ok()).unwrap_or(2.);
                native::place(&webview, id, l.page, l.size, scale)
            }
            None => native::park(&webview, id, size),
        }
        layout
    }

    /// Lay a page that isn't showing out of sight at `size`, so it lays out there.
    pub fn park(&self, id: u64, size: (f64, f64)) {
        let webview = self
            .with(id, |p| {
                p.size = size;
                p.shown = false;
                p.webview.clone()
            })
            .flatten();
        if let Some(webview) = webview {
            native::park(&webview, id, size);
        }
    }

    pub fn set_viewport(&self, id: u64, viewport: Viewport) {
        let viewport = Viewport { preset: viewport.preset.filter(|i| *i < PRESETS.len()), rotated: viewport.rotated && viewport.preset.is_some() };
        self.with(id, |p| p.viewport = viewport);
        self.changed(id);
    }

    pub fn set_annotating(&self, id: u64, on: bool) {
        let webview = self
            .with(id, |p| {
                p.annotating = on;
                p.webview.clone()
            })
            .flatten();
        let Some(webview) = webview else { return };
        let _ = webview.eval(format!("window.__chat && __chat.annotate({on})"));
        // So Escape reaches the page.
        if on {
            let _ = webview.set_focus();
        }
        self.changed(id);
    }

    /// The message was sent or cleared: its annotations went with it.
    pub fn clear_notes(&self, id: u64) {
        let had = self.with(id, |p| {
            p.kept.clear();
            std::mem::replace(&mut p.notes, 0) > 0
        });
        if had == Some(true) {
            self.eval(id, "window.__chat && __chat.clearPins()");
            self.changed(id);
        }
    }

    pub fn close(&self, id: u64) {
        let Some(page) = self.all(|pages| pages.remove(&id)) else { return };
        serve::unregister(&page.label);
        self.agent_pages.lock().unwrap_or_else(|e| e.into_inner()).retain(|_, p| *p != id);
        for (_, result) in page.results {
            let _ = result.send((false, "The page was closed.".into()));
        }
        if let Some(webview) = page.webview {
            native::remove(&webview, id);
            let _ = webview.close();
        }
    }

    /// A window closed: its pages went with it.
    pub fn forget_window(&self, window: &str) {
        let ids: Vec<u64> = self.all(|pages| pages.values().filter(|p| p.window == window).map(|p| p.id).collect());
        for id in ids {
            self.close(id);
        }
    }

    /// The most recently used page in a tab of `project`.
    pub fn last_of_project(&self, project: ProjectId) -> Option<u64> {
        self.all(|pages| pages.values().filter(|p| p.tab && p.project == Some(project) && p.error.is_none()).max_by_key(|p| p.touched).map(|p| p.id))
    }

    /// The tab's page showing canvas `dir`, in window `window`.
    pub fn showing_canvas(&self, window: &str, dir: &std::path::Path) -> Option<u64> {
        self.all(|pages| pages.values().find(|p| p.tab && p.window == window && p.canvas.as_ref().is_some_and(|c| c.dir == dir)).map(|p| p.id))
    }

    /// Something a page's script said.
    pub fn on_message(self: &Arc<Self>, id: u64, message: PageMessage) {
        match message {
            PageMessage::Console { level, text } => {
                self.with(id, |p| {
                    if p.console.len() == CONSOLE_LINES {
                        p.console.pop_front();
                    }
                    p.console.push_back((level, text));
                });
            }
            PageMessage::Annotation(annotation) => self.take_annotation(id, annotation),
            PageMessage::AnnotationEdit { id: pin, comment } => {
                let change = self
                    .with(id, |p| {
                        let note = p.kept.iter_mut().find(|n| n.annotation.id == pin)?;
                        let old = note.clone();
                        note.annotation.comment = comment;
                        Some((old, note.clone(), p.window.clone()))
                    })
                    .flatten();
                if let Some((old, new, window)) = change {
                    self.emit_ui(&window, "browser_reannotated", serde_json::json!({ "page": id, "old": old, "new": new }));
                }
            }
            PageMessage::AnnotationRemove { id: pin } => {
                let change = self
                    .with(id, |p| {
                        let at = p.kept.iter().position(|n| n.annotation.id == pin)?;
                        Some((p.kept.remove(at), p.window.clone()))
                    })
                    .flatten();
                if let Some((old, window)) = change {
                    self.emit_ui(&window, "browser_reannotated", serde_json::json!({ "page": id, "old": old, "new": null }));
                }
            }
            PageMessage::AnnotateOff | PageMessage::AnnotateOn => {
                let on = matches!(message, PageMessage::AnnotateOn);
                self.with(id, |p| p.annotating = on);
                self.changed(id);
            }
            PageMessage::Result { id: run, ok, value } => {
                if let Some(Some(result)) = self.with(id, |p| p.results.remove(&run)) {
                    let _ = result.send((ok, value));
                }
            }
            // Saved to canvas.json; the board reads it again when the watcher sees it.
            PageMessage::CanvasEdit { change } => {
                let dir = self.with(id, |p| p.canvas.as_ref().map(|c| c.dir.clone())).flatten();
                if let Some(dir) = dir
                    && let Err(why) = canvas::edit(&dir, &change)
                {
                    let why = serde_json::to_string(&why).unwrap_or_default();
                    self.eval(id, &format!("console.error({why})"));
                }
            }
            // The view is asked where it is: a page's word for it isn't taken.
            PageMessage::Moved => {
                let me = self.clone();
                std::thread::spawn(move || {
                    let Some(webview) = me.webview(id) else { return };
                    let Ok(url) = webview.url() else { return };
                    let url = url.to_string();
                    if me.with(id, |p| std::mem::replace(&mut p.url, url.clone()) != url) == Some(true) {
                        me.changed(id);
                    }
                });
            }
        }
    }

    /// Tell window `window`'s interface something.
    fn emit_ui(&self, window: &str, event: &str, payload: serde_json::Value) {
        let _ = self.handle.emit_to(tauri::EventTarget::webview(crate::window::ui_label(window)), event, payload);
    }

    /// Picture the annotated element, keep the picture, and hand both to the interface.
    fn take_annotation(self: &Arc<Self>, id: u64, annotation: Annotation) {
        // On a canvas: the board's own crop, pictured at the screen's scale
        // however far the board is zoomed out, so it's sharp.
        let (rect, width) = match annotation.crop {
            Some(rect) => (rect, annotation.zoom.filter(|z| *z > 0.).map(|z| rect.width / z)),
            None => (crop(&annotation), None),
        };
        let taken = self.picture(id, Some(rect), width);
        let me = self.clone();
        std::thread::spawn(move || {
            let png = taken.recv_timeout(Duration::from_secs(20)).ok().flatten();
            let image = png.and_then(|png| chat_core::agent::store_image(&png, "png"));
            let Some((n, window)) = me.with(id, |p| {
                p.notes += 1;
                (p.notes, p.window.clone())
            }) else {
                return;
            };
            me.eval(id, &format!("window.__chat && __chat.pinned({}, {n})", annotation.id));
            let note = Note { annotation, image, n };
            // Sent at once, it's gone from the message before it could change.
            if !note.annotation.send {
                me.with(id, |p| p.kept.push(note.clone()));
            }
            me.emit_ui(&window, "browser_annotated", serde_json::json!({ "page": id, "note": note }));
            me.changed(id);
        });
    }

    /// Reload a local page when a file it's made of changes: the files the
    /// app served it. Dev servers reload their own pages, so they're left
    /// alone. A canvas is told what changed instead of reloading, so the board
    /// keeps its place; anything in its folder counts, as screens are added.
    fn watch(self: &Arc<Self>, id: u64) {
        use notify::Watcher as _;
        let Some((url, allowed, canvas_dir)) = self.with(id, |p| {
            p.watcher = None;
            p.watched.clear();
            (p.url.clone(), p.allowed.clone(), p.canvas.as_ref().map(|c| c.dir.clone()))
        }) else {
            return;
        };
        if serve::local_path(&url).is_none() {
            return;
        }
        let (changed, changes) = mpsc::channel::<Vec<PathBuf>>();
        let within = canvas_dir.clone();
        let served = allowed.clone();
        let Ok(mut watcher) = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            let Ok(event) = event else { return };
            if matches!(event.kind, notify::EventKind::Access(_)) {
                return;
            }
            let paths: Vec<PathBuf> = event.paths.into_iter().filter(|p| served.was_served(p) || within.as_ref().is_some_and(|dir| p.starts_with(dir))).collect();
            if !paths.is_empty() {
                let _ = changed.send(paths);
            }
        }) else {
            return;
        };
        if let Some(dir) = &canvas_dir {
            let _ = watcher.watch(dir, notify::RecursiveMode::Recursive);
        }
        self.with(id, |p| p.watcher = Some(watcher));
        self.watch_served(id);
        let me = self.clone();
        // Ends when the watcher (and so the sender) goes with the next load.
        std::thread::spawn(move || {
            while let Ok(mut paths) = changes.recv() {
                std::thread::sleep(SETTLE);
                while let Ok(more) = changes.try_recv() {
                    paths.extend(more);
                }
                paths.sort();
                paths.dedup();
                let Some(is_canvas) = me.with(id, |p| p.canvas.is_some()) else { break };
                if is_canvas {
                    let urls: Vec<String> = paths.iter().map(|p| serve::local_url(p)).collect();
                    let urls = serde_json::to_string(&urls).unwrap_or_default();
                    me.eval(id, &format!("window.__canvas && __canvas.changed({urls})"));
                    me.watch_served(id);
                    // Mobile or web may have changed with the board.
                    me.with(id, |p| p.canvas = read_canvas(&p.url));
                    me.changed(id);
                } else {
                    me.reload(id);
                }
            }
        });
        // What a page loads after it has loaded (lazy images, imports): look again in a moment.
        let me = self.clone();
        std::thread::spawn(move || {
            std::thread::sleep(LATE_LOADS);
            me.watch_served(id);
        });
    }

    /// Watch the folders of what the page has been served that aren't yet.
    fn watch_served(&self, id: u64) {
        use notify::Watcher as _;
        self.with(id, |p| {
            let dirs = p.allowed.served_dirs();
            let Some(watcher) = p.watcher.as_mut() else { return };
            for dir in dirs {
                if !p.watched.contains(&dir) && watcher.watch(&dir, notify::RecursiveMode::NonRecursive).is_ok() {
                    p.watched.insert(dir);
                }
            }
        });
    }

    /// Chat's look changed: canvases follow.
    pub fn set_theme(&self, css: &str) {
        if !serve::set_theme(css) {
            return;
        }
        let canvases: Vec<u64> = self.all(|pages| pages.values().filter(|p| p.canvas.is_some()).map(|p| p.id).collect());
        let css = serde_json::to_string(css).unwrap_or_default();
        for id in canvases {
            self.eval(id, &format!("window.__canvas && __canvas.theme({css})"));
        }
    }
}

/// Where to picture an annotated element: around it, a little wider, within the viewport.
pub fn crop(a: &Annotation) -> Rect {
    const PAD: f64 = 12.;
    let (vw, vh) = (a.viewport.width.max(1.), a.viewport.height.max(1.));
    let x = (a.rect.x - PAD).clamp(0., vw);
    let y = (a.rect.y - PAD).clamp(0., vh);
    let right = (a.rect.x + a.rect.width + PAD).clamp(x, vw);
    let bottom = (a.rect.y + a.rect.height + PAD).clamp(y, vh);
    // Something to look at even when the element is off screen or empty.
    if right - x < 4. || bottom - y < 4. {
        return Rect { x: 0., y: 0., width: vw, height: vh };
    }
    Rect { x, y, width: right - x, height: bottom - y }
}

// ── The native views ────────────────────────────────────────────────────────

#[cfg(target_os = "macos")]
mod native {
    //! macOS: each page's WKWebView lives in a plain NSView of its own (its
    //! host), inserted just below the interface's view. The host takes the
    //! place it's given and its bounds are scaled, so a preset's screen is
    //! laid out at its true size at the screen's pixel ratio, drawn scaled
    //! down, with clicks landing where they're drawn (WebKit's page zoom
    //! scales CSS pixels instead, dropping devicePixelRatio).
    use super::{Rect, get};
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, AnyProtocol, ClassBuilder, Sel};
    use objc2::{msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use tauri::Webview;

    /// NSWindowBelow.
    const BELOW: isize = -1;

    struct Host {
        host: Retained<AnyObject>,
        page: usize,
    }

    thread_local! {
        // Main thread only: that's where `with_webview` runs.
        static HOSTS: RefCell<HashMap<u64, Host>> = RefCell::new(HashMap::new());
    }
    /// Which page each WKWebView is, for the messages it posts.
    static PAGES: Mutex<Vec<(usize, u64)>> = Mutex::new(Vec::new());

    fn page_of(view: usize) -> Option<u64> {
        PAGES.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(v, _)| *v == view).map(|(_, id)| *id)
    }

    unsafe extern "C-unwind" fn did_receive(_: &AnyObject, _: Sel, _: *mut AnyObject, message: *mut AnyObject) {
        unsafe {
            if message.is_null() {
                return;
            }
            // Only the page itself speaks for it, not a frame in it.
            let frame: *mut AnyObject = msg_send![message, frameInfo];
            if frame.is_null() {
                return;
            }
            let main: bool = msg_send![frame, isMainFrame];
            if !main {
                return;
            }
            let view: *mut AnyObject = msg_send![message, webView];
            let body: *mut AnyObject = msg_send![message, body];
            let Some(string) = AnyClass::get(c"NSString") else { return };
            if body.is_null() {
                return;
            }
            let is_string: bool = msg_send![body, isKindOfClass: string];
            if !is_string {
                return;
            }
            let text = (*(body as *const NSString)).to_string();
            let (Some(id), Some(browser)) = (page_of(view as usize), get()) else { return };
            if let Ok(message) = serde_json::from_str::<super::PageMessage>(&text) {
                browser.on_message(id, message);
            }
        }
    }

    /// The one object every page's messages come to.
    fn handler() -> *mut AnyObject {
        static HANDLER: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
        *HANDLER.get_or_init(|| unsafe {
            let superclass = AnyClass::get(c"NSObject").expect("NSObject");
            let mut builder = ClassBuilder::new(c"ChatPageMessages", superclass).expect("a new class");
            builder.add_method(sel!(userContentController:didReceiveScriptMessage:), did_receive as unsafe extern "C-unwind" fn(_, _, _, _));
            if let Some(protocol) = AnyProtocol::get(c"WKScriptMessageHandler") {
                builder.add_protocol(protocol);
            }
            let class = builder.register();
            let object: Retained<AnyObject> = msg_send![class, new];
            // Kept for the app's life.
            Retained::into_raw(object) as usize
        }) as *mut AnyObject
    }

    /// Put the page's WKWebView in a host below the interface, and listen to it.
    pub fn adopt(webview: &Webview, id: u64, ui: &str, parked: (f64, f64)) {
        let ui = ui.to_string();
        let _ = webview.with_webview(move |w| unsafe {
            let page = w.inner() as *mut AnyObject;
            let Some(ui_view) = crate::layers::ui_view(&ui) else { return };
            let ui_view = ui_view as *mut AnyObject;
            let parent: *mut AnyObject = msg_send![ui_view, superview];
            if parent.is_null() {
                return;
            }
            let Some(class) = AnyClass::get(c"NSView") else { return };
            let host: Retained<AnyObject> = msg_send![class, new];
            let _: () = msg_send![&*host, setAutoresizesSubviews: false];
            let _: () = msg_send![page, removeFromSuperview];
            let _: () = msg_send![&*host, addSubview: page];
            // Under the interface, whatever was added after it.
            let _: () = msg_send![parent, addSubview: &*host, positioned: BELOW, relativeTo: ui_view];
            let _: () = msg_send![&*host, setHidden: true];
            let config: *mut AnyObject = msg_send![page, configuration];
            let controller: *mut AnyObject = msg_send![config, userContentController];
            let name = NSString::from_str("chatPage");
            let _: () = msg_send![controller, addScriptMessageHandler: handler(), name: &*name];
            PAGES.lock().unwrap_or_else(|e| e.into_inner()).push((page as usize, id));
            HOSTS.with(|h| h.borrow_mut().insert(id, Host { host, page: page as usize }));
            frame(id, -(parked.0 + 100.), 0., parked.0, parked.1, parked);
        });
    }

    /// Set the host's frame (window points, from the top-left) and the page's size in CSS pixels.
    unsafe fn frame(id: u64, x: f64, y: f64, width: f64, height: f64, size: (f64, f64)) {
        HOSTS.with(|hosts| unsafe {
            let hosts = hosts.borrow();
            let Some(host) = hosts.get(&id) else { return };
            let parent: *mut AnyObject = msg_send![&*host.host, superview];
            if parent.is_null() {
                return;
            }
            let flipped: bool = msg_send![parent, isFlipped];
            let outer: NSRect = msg_send![parent, frame];
            let y = if flipped { y } else { outer.size.height - y - height };
            let _: () = msg_send![&*host.host, setFrame: NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))];
            let (pw, ph) = (size.0.max(1.), size.1.max(1.));
            let _: () = msg_send![&*host.host, setBoundsSize: NSSize::new(pw, ph)];
            let _: () = msg_send![host.page as *mut AnyObject, setFrame: NSRect::new(NSPoint::new(0., 0.), NSSize::new(pw, ph))];
        });
    }

    fn set_hidden(id: u64, hide: bool) {
        HOSTS.with(|hosts| unsafe {
            let hosts = hosts.borrow();
            let Some(host) = hosts.get(&id) else { return };
            if hide {
                reclaim_keys(&host.host);
            }
            let _: () = msg_send![&*host.host, setHidden: hide];
        });
    }

    /// A page that's hidden while it has the keys hands them to the bare
    /// window, and every keystroke is dropped: they go to the interface.
    unsafe fn reclaim_keys(host: &AnyObject) {
        unsafe {
            let window: *mut AnyObject = msg_send![host, window];
            if window.is_null() {
                return;
            }
            let responder: *mut AnyObject = msg_send![window, firstResponder];
            let Some(view_class) = AnyClass::get(c"NSView") else { return };
            if responder.is_null() {
                return;
            }
            let is_view: bool = msg_send![responder, isKindOfClass: view_class];
            if !is_view {
                return;
            }
            let inside: bool = msg_send![responder, isDescendantOf: host];
            if !inside {
                return;
            }
            let parent: *mut AnyObject = msg_send![host, superview];
            let views: *mut AnyObject = msg_send![parent, subviews];
            let count: usize = msg_send![views, count];
            // The interface is the topmost view.
            if count > 0 {
                let top: *mut AnyObject = msg_send![views, objectAtIndex: count - 1];
                let _: bool = msg_send![window, makeFirstResponder: top];
            }
        }
    }

    /// Edges rounded inward to whole device pixels: a view on a fractional edge bleeds a pixel over what's beside it.
    fn inward(start: f64, length: f64, scale: f64) -> (f64, f64) {
        let a = (start * scale).ceil() / scale;
        let b = ((start + length) * scale).floor() / scale;
        (a, (b - a).max(0.))
    }

    pub fn place(webview: &Webview, id: u64, at: Rect, size: (f64, f64), scale: f64) {
        let _ = webview.with_webview(move |_| unsafe {
            let (x, width) = inward(at.x, at.width, scale);
            let (y, height) = inward(at.y, at.height, scale);
            frame(id, x, y, width, height, size);
            set_hidden(id, false);
        });
    }

    pub fn park(webview: &Webview, id: u64, size: (f64, f64)) {
        let _ = webview.with_webview(move |_| unsafe {
            set_hidden(id, true);
            frame(id, -(size.0 + 100.), 0., size.0, size.1, size);
        });
    }

    pub fn remove(webview: &Webview, id: u64) {
        let _ = webview.with_webview(move |_| unsafe {
            PAGES.lock().unwrap_or_else(|e| e.into_inner()).retain(|(_, p)| *p != id);
            if let Some(host) = HOSTS.with(|h| h.borrow_mut().remove(&id)) {
                reclaim_keys(&host.host);
                let _: () = msg_send![&*host.host, removeFromSuperview];
            }
        });
    }

    fn host_hidden(id: u64) -> bool {
        HOSTS.with(|h| h.borrow().get(&id).map(|h| unsafe { msg_send![&*h.host, isHidden] }).unwrap_or(false))
    }

    /// A PNG of the page as WebKit draws it, or of `rect` in it, `width`
    /// points wide if given. WebKit won't picture a hidden view: one that's
    /// hidden is shown out of sight for the picture, and hidden again after.
    pub fn snapshot(webview: &Webview, id: u64, rect: Option<Rect>, width: Option<f64>, done: impl FnOnce(Option<Vec<u8>>) + Send + 'static) {
        let done = Mutex::new(Some(done));
        let _ = webview.with_webview(move |w| unsafe {
            use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
            use objc2_foundation::{NSDictionary, NSError, NSNumber};
            use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
            let Some(done) = done.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
            let view = w.inner() as *mut WKWebView;
            let was_hidden = host_hidden(id);
            if was_hidden {
                HOSTS.with(|h| {
                    if let Some(h) = h.borrow().get(&id) {
                        let _: () = msg_send![&*h.host, setHidden: false];
                    }
                });
            }
            let config = WKSnapshotConfiguration::new(objc2::MainThreadMarker::new_unchecked());
            if let Some(r) = rect {
                use objc2_core_foundation::{CGPoint, CGRect, CGSize};
                config.setRect(CGRect::new(CGPoint::new(r.x, r.y), CGSize::new(r.width, r.height)));
            }
            if let Some(width) = width {
                config.setSnapshotWidth(Some(&NSNumber::new_f64(width)));
            }
            config.setAfterScreenUpdates(true);
            let done = std::cell::Cell::new(Some(done));
            let block = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
                let png = image
                    .as_ref()
                    .and_then(|i| i.TIFFRepresentation())
                    .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                    .and_then(|rep| rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()))
                    .map(|png| png.to_vec());
                // Shown meanwhile: left be.
                if was_hidden && get().and_then(|b| b.with(id, |p| p.shown)) != Some(true) {
                    HOSTS.with(|h| {
                        if let Some(h) = h.borrow().get(&id) {
                            let _: () = msg_send![&*h.host, setHidden: true];
                        }
                    });
                }
                if let Some(done) = done.take() {
                    done(png);
                }
            });
            (*view).takeSnapshotWithConfiguration_completionHandler(Some(&config), &block);
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    //! Elsewhere the page is laid where it's told, at its pane's size (no
    //! scaled presets yet), and there's no picture to ask for yet.
    use super::Rect;
    use tauri::{LogicalPosition, LogicalSize, Webview};

    pub fn adopt(_: &Webview, _: u64, _: &str, _: (f64, f64)) {}

    pub fn place(webview: &Webview, _: u64, at: Rect, _: (f64, f64), _: f64) {
        let _ = webview.set_position(LogicalPosition::new(at.x, at.y));
        let _ = webview.set_size(LogicalSize::new(at.width, at.height));
        let _ = webview.show();
    }

    pub fn park(webview: &Webview, _: u64, size: (f64, f64)) {
        let _ = webview.hide();
        let _ = webview.set_position(LogicalPosition::new(-(size.0 + 100.), 0.));
        let _ = webview.set_size(LogicalSize::new(size.0, size.1));
    }

    pub fn remove(_: &Webview, _: u64) {}

    pub fn snapshot(_: &Webview, _: u64, _: Option<Rect>, _: Option<f64>, done: impl FnOnce(Option<Vec<u8>>) + Send + 'static) {
        done(None)
    }
}

// ── Commands ────────────────────────────────────────────────────────────────

fn browser() -> Result<&'static Arc<Browser>, String> {
    get().ok_or_else(|| "The browser isn't up yet.".to_string())
}

/// The project's main folder and all its folders, by its id.
pub fn project_roots(app: &crate::state::App, project: Option<ProjectId>) -> (Option<PathBuf>, Vec<PathBuf>) {
    let Some(project) = project else { return (None, Vec::new()) };
    app.with(|c| c.project_index(project).map(|p| (c.projects[p].path.clone(), c.projects[p].roots())).unwrap_or_default())
}

/// A new page for a browser tab in the asking interface's window: its id.
#[tauri::command]
pub async fn page_create(webview: Webview, app: tauri::State<'_, crate::state::App>, project: Option<ProjectId>, url: Option<String>) -> Result<u64, String> {
    let browser = browser()?.clone();
    let (root, roots) = project_roots(&app, project);
    let url = url.map(|u| serve::normalize(&u, root.as_deref())).unwrap_or_else(|| "about:blank".into());
    let window = webview.window().label().to_string();
    // Off the main thread: adding a webview waits on it.
    tauri::async_runtime::spawn_blocking(move || browser.open(&window, project, root, roots, &url, true, PARKED)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn page_state(id: u64) -> Option<PageView> {
    get()?.with(id, |p| p.view())
}

/// Lay the page into its pane (the interface's CSS pixels), or hide it (`null`).
#[tauri::command]
pub fn page_place(id: u64, pane: Option<Rect>) -> Option<Layout> {
    get()?.place(id, pane)
}

/// Go where the address bar says, read against the page's project; the keys go to the page.
#[tauri::command]
pub fn page_navigate(id: u64, input: String) -> Result<String, String> {
    let browser = browser()?;
    let root = browser.with(id, |p| p.root.clone()).ok_or("This page has closed.")?;
    let url = serve::normalize(&input, root.as_deref());
    browser.load(id, &url);
    if let Some(w) = browser.webview(id) {
        let _ = w.set_focus();
    }
    Ok(url)
}

/// Back, forward, reload, stop, or take the keys.
#[tauri::command]
pub fn page_action(id: u64, action: String) -> Result<(), String> {
    let browser = browser()?;
    match action.as_str() {
        "back" => browser.eval(id, "history.back()"),
        "forward" => browser.eval(id, "history.forward()"),
        "reload" => browser.reload(id),
        "stop" => browser.eval(id, "window.stop()"),
        "focus" => {
            if let Some(w) = browser.webview(id) {
                let _ = w.set_focus();
            }
        }
        _ => return Err(format!("No page action {action:?}.")),
    }
    Ok(())
}

#[tauri::command]
pub fn page_annotate(id: u64, on: bool) {
    if let Some(b) = get() {
        b.set_annotating(id, on);
    }
}

#[tauri::command]
pub fn page_set_viewport(id: u64, viewport: Viewport) {
    if let Some(b) = get() {
        b.set_viewport(id, viewport);
    }
}

#[tauri::command]
pub fn page_clear_notes(id: u64) {
    if let Some(b) = get() {
        b.clear_notes(id);
    }
}

#[tauri::command]
pub fn page_close(id: u64) {
    if let Some(b) = get() {
        b.close(id);
    }
}

/// The interface (re)started: pages it had tabs for are nobody's now.
#[tauri::command]
pub fn page_forget_window(webview: Webview) {
    if let Some(b) = get() {
        let window = webview.window().label().to_string();
        let ids: Vec<u64> = b.all(|pages| pages.values().filter(|p| p.window == window && p.tab).map(|p| p.id).collect());
        for id in ids {
            b.close(id);
        }
    }
}

#[tauri::command]
pub fn page_presets() -> Vec<Preset> {
    PRESETS.to_vec()
}

/// Chat's look as CSS variables, for the canvas viewer.
#[tauri::command]
pub fn browser_theme(css: String) {
    if let Some(b) = get() {
        b.set_theme(&css);
    }
}

/// A canvas in a project, as a blank tab and the Context page offer it.
#[derive(Clone, PartialEq, serde::Serialize)]
pub struct CanvasEntry {
    pub name: String,
    pub dir: PathBuf,
    pub url: String,
    pub detail: String,
    pub platform: Option<Platform>,
}

pub fn canvases_in(roots: &[PathBuf]) -> Vec<CanvasEntry> {
    roots
        .iter()
        .flat_map(|root| {
            canvas::list(root).into_iter().map(move |(folder, found)| {
                let dir = canvas::canvases_dir(root).join(&folder);
                let dir = dunce::canonicalize(&dir).unwrap_or(dir);
                let url = serve::local_url(&dir) + "/";
                match found {
                    Ok(c) => {
                        let kind = match c.platform {
                            Platform::Mobile => "Mobile app",
                            Platform::Web => "Web app",
                        };
                        let n = c.artboards.len();
                        CanvasEntry { name: c.name, dir, url, detail: format!("{kind} · {n} screen{}", if n == 1 { "" } else { "s" }), platform: Some(c.platform) }
                    }
                    Err(_) => CanvasEntry { name: folder, dir, url, detail: "Can't be read".into(), platform: None },
                }
            })
        })
        .collect()
}

#[derive(serde::Serialize)]
pub struct ServerEntry {
    pub port: u16,
    pub pid: u32,
    pub command: String,
    /// Where it runs, within the project.
    pub place: String,
}

fn server_entries(servers: Vec<crate::dev_servers::DevServer>, roots: &[PathBuf]) -> Vec<ServerEntry> {
    servers.into_iter().map(|s| ServerEntry { place: crate::dev_servers::place(&s, roots), port: s.port, pid: s.pid, command: s.command }).collect()
}

/// What a blank tab offers: the project's canvases and the dev servers running in it.
#[tauri::command]
pub async fn browser_start(app: tauri::State<'_, crate::state::App>, project: Option<ProjectId>) -> Result<serde_json::Value, String> {
    let (_, roots) = project_roots(&app, project);
    tauri::async_runtime::spawn_blocking(move || {
        let servers = server_entries(crate::dev_servers::dev_servers(&roots), &roots);
        serde_json::json!({ "canvases": canvases_in(&roots), "servers": servers })
    })
    .await
    .map_err(|e| e.to_string())
}

/// The project's canvases, for the Context page.
#[tauri::command]
pub async fn browser_canvases(app: tauri::State<'_, crate::state::App>, project: Option<ProjectId>) -> Result<Vec<CanvasEntry>, String> {
    let (_, roots) = project_roots(&app, project);
    tauri::async_runtime::spawn_blocking(move || canvases_in(&roots)).await.map_err(|e| e.to_string())
}

/// The dev servers thread `thread`'s agent started that are still listening.
#[tauri::command]
pub async fn thread_servers(app: tauri::State<'_, crate::state::App>, thread: usize) -> Result<Vec<ServerEntry>, String> {
    let roots = app.with(|c| c.thread_at(thread).map(|(p, _)| c.projects[p].roots()).unwrap_or_default());
    tauri::async_runtime::spawn_blocking(move || {
        let tag = crate::sessions::thread_tag(thread);
        let mut found = crate::dev_servers::by_thread(&tag);
        server_entries(found.remove(&tag).unwrap_or_default(), &roots)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Stop a dev server the app lists: only one still listening on `port`,
/// started by one of this run's agents or running in the project.
#[tauri::command]
pub async fn dev_server_stop(app: tauri::State<'_, crate::state::App>, project: Option<ProjectId>, pid: u32, port: u16) -> Result<(), String> {
    let (_, roots) = project_roots(&app, project);
    tauri::async_runtime::spawn_blocking(move || {
        let tag = format!("{}-", std::process::id());
        let mut listed = crate::dev_servers::by_thread(&tag).into_values().flatten().chain(crate::dev_servers::dev_servers(&roots));
        match listed.find(|s| s.pid == pid && s.port == port) {
            Some(server) => {
                crate::dev_servers::stop(&server);
                Ok(())
            }
            None => Err("That server isn't running anymore.".to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where a `chat://canvas/<folder>` link points in the project, and the tab
/// already showing it in this window, if one is.
#[tauri::command]
pub fn canvas_target(webview: Webview, app: tauri::State<'_, crate::state::App>, project: Option<ProjectId>, folder: String) -> Result<serde_json::Value, String> {
    let (_, roots) = project_roots(&app, project);
    let folder = canvas::linked(&folder).unwrap_or(&folder).to_string();
    let dir = roots.iter().find_map(|r| canvas::find(r, &folder)).ok_or_else(|| format!("There's no canvas “{folder}” in this project."))?;
    let dir = dunce::canonicalize(&dir).unwrap_or(dir);
    let window = webview.window().label().to_string();
    let showing = get().and_then(|b| b.showing_canvas(&window, &dir));
    Ok(serde_json::json!({ "url": serve::local_url(&dir) + "/", "page": showing }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lays_presets_out_at_their_size_scaled_to_fit() {
        let phone = PRESETS.iter().position(|p| p.name == "iPhone 16 Pro").unwrap();
        let mut v = Viewport { preset: Some(phone), rotated: false };
        assert_eq!(v.size(), Some((402., 874.)));
        // Room enough: never scaled up.
        assert_eq!(v.zoom((1000., 1000.)), 1.);
        // Too short: scaled by height.
        assert!((v.zoom((1000., 437.)) - 0.5).abs() < 1e-6);
        assert_eq!(v.label(0.5), "402×874 · 50%");
        v.rotated = true;
        assert_eq!(v.size(), Some((874., 402.)));
        assert_eq!(v.label(1.), "874×402");
        let fit = Viewport::default();
        assert_eq!((fit.size(), fit.zoom((10., 10.)), fit.label(1.)), (None, 1., "Fit".to_string()));
        let laptop = Viewport { preset: PRESETS.iter().position(|p| p.name == "Laptop"), rotated: false };
        assert_eq!(laptop.label(0.62), "1440×900 · 62%");
    }

    #[test]
    fn lays_pages_into_their_pane() {
        let pane = Rect { x: 300., y: 80., width: 800., height: 600. };
        // Fit: the pane, short of the dividers either side.
        let fit = layout(Viewport::default(), pane);
        assert_eq!(fit.page, Rect { x: 301., y: 80., width: 798., height: 600. });
        assert_eq!((fit.frame, fit.size, fit.zoom), (None, (798., 600.), 1.));
        // A laptop's screen: scaled to the room inside the margins, centred, edged.
        let laptop = Viewport { preset: PRESETS.iter().position(|p| p.name == "Laptop"), rotated: false };
        let l = layout(laptop, pane);
        let zoom = (800. - 26.) / 1440.;
        assert!((l.zoom - zoom).abs() < 1e-9);
        let frame = l.frame.unwrap();
        assert_eq!((frame.width, frame.height), ((1440. * zoom).floor() + 2., (900. * zoom).floor() + 2.));
        assert_eq!((frame.x, frame.y), (300. + ((800. - frame.width) / 2.).max(12.), 92.));
        assert_eq!(l.page, Rect { x: frame.x + 1., y: frame.y + 1., width: frame.width - 2., height: frame.height - 2. });
        assert_eq!(l.size, (1440., 900.));
        assert_eq!(l.label, format!("1440×900 · {:.0}%", zoom * 100.));
        // A phone fits whole: at its size, centred.
        let phone = Viewport { preset: PRESETS.iter().position(|p| p.name == "iPhone SE"), rotated: false };
        let p = layout(phone, Rect { x: 0., y: 0., width: 1000., height: 800. });
        assert_eq!((p.zoom, p.label.as_str()), (1., "375×667"));
        assert_eq!(p.frame.unwrap(), Rect { x: (1000. - 377.) / 2., y: 12., width: 377., height: 669. });
    }

    fn annotation() -> Annotation {
        Annotation { rect: Rect { x: 40., y: 300., width: 120., height: 48. }, viewport: Size { width: 800., height: 600. }, ..Default::default() }
    }

    #[test]
    fn crops_around_the_element_within_the_viewport() {
        let a = annotation();
        assert_eq!(crop(&a), Rect { x: 28., y: 288., width: 144., height: 72. });
        let edge = Annotation { rect: Rect { x: -50., y: 580., width: 100., height: 100. }, ..a.clone() };
        assert_eq!(crop(&edge), Rect { x: 0., y: 568., width: 62., height: 32. });
        let gone = Annotation { rect: Rect { x: 0., y: 2000., width: 10., height: 10. }, ..a };
        assert_eq!(crop(&gone), Rect { x: 0., y: 0., width: 800., height: 600. });
    }

    #[test]
    fn reads_what_the_page_sends() {
        let json = r#"{"kind":"annotation","id":1,"comment":"hi","selector":"p","html":"<p>x</p>","text":"x",
            "styles":{"color":"red"},"source":null,"rect":{"x":1,"y":2,"width":3,"height":4},
            "viewport":{"width":10,"height":20},"url":"file:///a.html","title":""}"#;
        let PageMessage::Annotation(a) = serde_json::from_str(json).unwrap() else { panic!("not an annotation") };
        assert_eq!((a.id, a.comment.as_str(), a.rect.height, a.viewport.width), (1, "hi", 4., 10.));
        assert_eq!(serde_json::from_str::<PageMessage>(r#"{"kind":"annotate_off"}"#).unwrap(), PageMessage::AnnotateOff);
        assert_eq!(serde_json::from_str::<PageMessage>(r#"{"kind":"moved"}"#).unwrap(), PageMessage::Moved);
        assert!(is_page("page-3") && !is_page("ui") && !is_page("ui-main-2"));
    }
}
