//! Local files in the browser tab, served by the app as `chat://files/<path>`
//! rather than opened as `file://` URLs. WebKit's messages from a `file://`
//! page don't reach the app (wry can't make a request of a URL without a
//! host), and the app decides here what a page may read: only folders that
//! were opened, or that belong to the page's project, so a page can't read the
//! rest of the disk. A canvas folder is served as the canvas viewer, in Chat's
//! own look, and `?board` as the board it lays out.
use chat_core::canvas::{self, Canvas, Platform};
use std::{
    borrow::Cow,
    collections::HashMap,
    path::{Component, Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
};
use tauri::http::{Request, Response, StatusCode, header::CONTENT_TYPE};

pub const SCHEME: &str = "chat";
/// WebView2 serves a custom scheme as `http://<scheme>.<host>`; WebKit as the scheme itself.
#[cfg(not(windows))]
pub const PREFIX: &str = "chat://files";
#[cfg(windows)]
pub const PREFIX: &str = "http://chat.files";

const VIEWER_PAGE: &str = include_str!("../assets/canvas/viewer.html");
const VIEWER_SCRIPT: &str = include_str!("../assets/canvas/viewer.js");

/// Folders a page may read from, and the files it has read since it started
/// loading, shared with the scheme handler.
#[derive(Clone, Default)]
pub struct Allowed {
    dirs: Arc<Mutex<Vec<PathBuf>>>,
    served: Arc<Mutex<std::collections::HashSet<PathBuf>>>,
}

/// Each page webview's allowance, by its label: the scheme handler is the app's, not the page's.
static PAGES: LazyLock<Mutex<HashMap<String, Allowed>>> = LazyLock::new(Default::default);
/// Chat's look as CSS variables, for the pages the app makes (the canvas viewer).
static THEME: Mutex<String> = Mutex::new(String::new());

pub fn register(label: &str, allowed: Allowed) {
    PAGES.lock().unwrap_or_else(|e| e.into_inner()).insert(label.to_string(), allowed);
}

pub fn unregister(label: &str) {
    PAGES.lock().unwrap_or_else(|e| e.into_inner()).remove(label);
}

/// Use `css` for the pages the app makes: whether it's new.
pub fn set_theme(css: &str) -> bool {
    let mut theme = THEME.lock().unwrap_or_else(|e| e.into_inner());
    let changed = *theme != css;
    if changed {
        *theme = css.to_string();
    }
    changed
}

pub fn theme() -> String {
    THEME.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

impl Allowed {
    pub fn new(roots: impl IntoIterator<Item = PathBuf>) -> Self {
        let allowed = Self::default();
        for root in roots {
            allowed.allow(&root);
        }
        allowed
    }

    /// Let the page read `dir` and what's in it.
    pub fn allow(&self, dir: &Path) {
        let Ok(dir) = dunce::canonicalize(dir) else { return };
        let mut dirs = self.dirs.lock().unwrap_or_else(|e| e.into_inner());
        if !dirs.iter().any(|d| dir.starts_with(d)) {
            dirs.retain(|d| !d.starts_with(&dir));
            dirs.push(dir);
        }
    }

    /// Let the page read the folder a URL being opened points into.
    pub fn allow_url(&self, url: &str) {
        if let Some(path) = local_path(url) {
            let dir = if path.is_dir() { path.as_path() } else { path.parent().unwrap_or(&path) };
            self.allow(dir);
        }
    }

    fn permits(&self, path: &Path) -> bool {
        self.dirs.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|d| path.starts_with(d))
    }

    fn served(&self) -> std::sync::MutexGuard<'_, std::collections::HashSet<PathBuf>> {
        self.served.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// A new page is loading: what the last one read no longer counts.
    pub fn forget_served(&self) {
        self.served().clear();
    }

    /// Whether the page has read `path` (as FSEvents gives it: resolved).
    pub fn was_served(&self, path: &Path) -> bool {
        self.served().contains(path)
    }

    /// The folders the files the page has read are in.
    pub fn served_dirs(&self) -> std::collections::BTreeSet<PathBuf> {
        self.served().iter().filter_map(|f| f.parent().map(Path::to_path_buf)).collect()
    }
}

/// An absolute path as the URL the browser tab opens it at.
pub fn local_url(path: &Path) -> String {
    let mut url = String::from(PREFIX);
    for (i, b) in chat_core::paths::to_url_path(path).bytes().enumerate() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => url.push(b as char),
            b':' if cfg!(windows) && i == 2 => url.push(':'),
            _ => url.push_str(&format!("%{b:02X}")),
        }
    }
    url
}

fn unescape(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(b)) => {
                out.push(b);
                i += 3;
            }
            (b, _) => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The path a local URL stands for: ours, or a `file://` one. No query or
/// fragment, and never above the root.
pub fn local_path(url: &str) -> Option<PathBuf> {
    let rest = url.strip_prefix(PREFIX).or_else(|| url.strip_prefix("file://"))?;
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let path = chat_core::paths::from_url_path(&unescape(rest));
    (path.is_absolute() && !path.components().any(|c| c == Component::ParentDir)).then_some(path)
}

/// The canvas a URL shows, if it's a canvas folder: resolved.
pub fn canvas_dir(url: &str) -> Option<PathBuf> {
    let dir = dunce::canonicalize(local_path(url)?).ok()?;
    dir.join(canvas::MANIFEST).is_file().then_some(dir)
}

/// Turn what was typed in the address bar into a URL: a scheme is kept, a
/// local address gets http, a path becomes a served file, something with a
/// dot gets https, and anything else is searched for.
pub fn normalize(input: &str, root: Option<&Path>) -> String {
    let text = input.trim();
    if text.is_empty() {
        return "about:blank".into();
    }
    // A file URL is served by the app instead.
    if let Some(path) = text.starts_with("file://").then(|| local_path(text)).flatten() {
        return local_url(&path);
    }
    if text.contains("://") || text.starts_with("about:") || text.starts_with("data:") {
        return text.to_string();
    }
    let local = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"];
    if local.iter().any(|h| text == *h || text.starts_with(&format!("{h}:")) || text.starts_with(&format!("{h}/"))) {
        return format!("http://{text}");
    }
    if let Some(port) = text.strip_prefix(':')
        && port.chars().next().is_some_and(|c| c.is_ascii_digit())
    {
        return format!("http://localhost:{port}");
    }
    let path = if let Some(rest) = text.strip_prefix("~/") {
        chat_core::paths::home().map(|home| home.join(rest))
    } else if text.starts_with('/') || Path::new(text).is_absolute() {
        Some(PathBuf::from(text))
    } else {
        root.map(|r| r.join(text)).filter(|p| p.exists())
    };
    if let Some(path) = path.filter(|p| p.exists()) {
        return local_url(&path);
    }
    if !text.contains(char::is_whitespace) && text.contains('.') {
        return format!("https://{text}");
    }
    let query: String = text
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("https://duckduckgo.com/?q={query}")
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs" | "cjs") => "text/javascript; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("avif") => "image/avif",
        Some("ico") => "image/x-icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        Some("ttf") => "font/ttf",
        Some("otf") => "font/otf",
        Some("wasm") => "application/wasm",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("txt" | "md") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn respond(status: StatusCode, kind: &str, body: Vec<u8>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, kind)
        // Always read afresh: the files change as they're worked on.
        .header("Cache-Control", "no-store")
        .body(Cow::<'static, [u8]>::Owned(body))
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// A folder without an index page, as a list of what's in it.
fn listing(dir: &Path) -> String {
    let mut entries: Vec<(bool, String)> = std::fs::read_dir(dir)
        .map(|read| {
            read.flatten()
                .filter_map(|e| Some((e.file_type().ok()?.is_dir(), e.file_name().to_string_lossy().into_owned())))
                .filter(|(_, name)| !name.starts_with('.'))
                .collect()
        })
        .unwrap_or_default();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let title = escape_html(&dir.to_string_lossy());
    let mut html = format!(
        "<!doctype html><meta charset=utf-8><title>{title}</title>\
         <style>body{{font:14px -apple-system,system-ui,sans-serif;margin:24px}}a{{display:block;padding:3px 0;color:#2563eb;text-decoration:none}}</style>\
         <h3>{title}</h3>"
    );
    for (is_dir, name) in entries {
        let shown = escape_html(&name);
        let link = escape_html(&local_url(&dir.join(&name)));
        html.push_str(&format!("<a href=\"{link}\">{shown}{}</a>", if is_dir { "/" } else { "" }));
    }
    html
}

/// Answer a page webview's request for a local file: `label` is the page's.
pub fn serve_for(label: &str, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let allowed = PAGES.lock().unwrap_or_else(|e| e.into_inner()).get(label).cloned();
    match allowed {
        Some(allowed) => serve(&allowed, request),
        // The interface and anything else the app shows reads nothing this way.
        None => respond(StatusCode::FORBIDDEN, "text/plain; charset=utf-8", b"Not a page of the browser tab.".to_vec()),
    }
}

/// Answer a page's request for a local file.
pub fn serve(allowed: &Allowed, request: Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let not_found = || respond(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", b"Not found".to_vec());
    let url = format!("{PREFIX}{}", request.uri().path());
    let Some(path) = local_path(&url).and_then(|p| dunce::canonicalize(&p).ok()) else { return not_found() };
    if !allowed.permits(&path) {
        return respond(StatusCode::FORBIDDEN, "text/plain; charset=utf-8", b"This page can't read files outside the folders opened in it.".to_vec());
    }
    // A canvas folder shows the board, and `?board` is what the board lays out.
    if path.is_dir() && path.join(canvas::MANIFEST).is_file() {
        allowed.served().insert(path.join(canvas::MANIFEST));
        return if request.uri().query() == Some("board") {
            respond(StatusCode::OK, "application/json", board(&path).into_bytes())
        } else {
            respond(StatusCode::OK, "text/html; charset=utf-8", viewer(&path, &theme()).into_bytes())
        };
    }
    let file = if path.is_dir() { path.join("index.html") } else { path.clone() };
    match std::fs::read(&file) {
        Ok(bytes) => {
            allowed.served().insert(dunce::canonicalize(&file).unwrap_or(file.clone()));
            respond(StatusCode::OK, mime(&file), bytes)
        }
        Err(_) if path.is_dir() => respond(StatusCode::OK, "text/html; charset=utf-8", listing(&path).into_bytes()),
        Err(_) => not_found(),
    }
}

// ── The canvas viewer ───────────────────────────────────────────────────────

/// The viewer page for the canvas in `dir`.
pub fn viewer(dir: &Path, theme: &str) -> String {
    let title = canvas::load(dir).map(|c| c.name).unwrap_or_else(|_| "Canvas".into());
    let title = title.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    VIEWER_PAGE.replace("{{TITLE}}", &title).replace("{{THEME}}", theme).replace("{{SCRIPT}}", VIEWER_SCRIPT)
}

#[derive(serde::Serialize)]
struct FrameOut {
    id: &'static str,
    name: &'static str,
    width: f64,
    height: f64,
}

#[derive(serde::Serialize)]
struct ArtboardOut {
    id: String,
    name: String,
    file: String,
    url: String,
    exists: bool,
    frame: FrameOut,
    /// Whether it has a frame of its own rather than the canvas's.
    own_frame: bool,
    x: f64,
    y: f64,
}

#[derive(serde::Serialize)]
struct Board {
    name: String,
    platform: Platform,
    /// The frame screens use unless they have their own, and the platform's frames to pick from.
    frame: String,
    frames: Vec<FrameOut>,
    start: Option<String>,
    artboards: Vec<ArtboardOut>,
    problems: Vec<String>,
}

/// The board as the viewer draws it: every artboard placed, at its frame's
/// size, with its page's URL, and what's wrong with the canvas.
pub fn board(dir: &Path) -> String {
    let board = match canvas::load(dir) {
        Ok(c) => lay_out(&c, dir),
        Err(why) => Board {
            name: "Canvas".into(),
            platform: Platform::Mobile,
            frame: Platform::Mobile.default_frame().id.into(),
            frames: frames(Platform::Mobile),
            start: None,
            artboards: Vec::new(),
            problems: vec![why],
        },
    };
    serde_json::to_string(&board).unwrap_or_default()
}

fn frames(platform: Platform) -> Vec<FrameOut> {
    platform.frames().iter().map(|f| FrameOut { id: f.id, name: f.name, width: f.width, height: f.height }).collect()
}

fn lay_out(c: &Canvas, dir: &Path) -> Board {
    let artboards = c
        .placed()
        .into_iter()
        .map(|p| {
            let path = canvas::inside(dir, &p.artboard.file);
            ArtboardOut {
                id: p.artboard.id.clone(),
                name: p.artboard.name.clone(),
                file: p.artboard.file.clone(),
                url: path.as_deref().map(local_url).unwrap_or_default(),
                exists: path.is_some_and(|p| p.is_file()),
                frame: FrameOut { id: p.frame.id, name: p.frame.name, width: p.frame.width, height: p.frame.height },
                own_frame: p.artboard.frame.as_deref().is_some_and(|f| c.platform.frame(f).is_some() && f != c.frame),
                x: p.x,
                y: p.y,
            }
        })
        .collect();
    let frame = c.platform.frame(&c.frame).unwrap_or_else(|| c.platform.default_frame()).id.to_string();
    Board { name: c.name.clone(), platform: c.platform, frame, frames: frames(c.platform), start: c.start.clone(), artboards, problems: c.problems(dir) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn get(allowed: &Allowed, url: &str) -> (u16, String, String) {
        let request = Request::builder().uri(url).body(Vec::new()).unwrap();
        let response = serve(allowed, request);
        let kind = response.headers().get(CONTENT_TYPE).map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
        (response.status().as_u16(), kind, String::from_utf8_lossy(response.body()).into_owned())
    }

    #[cfg(not(windows))]
    #[test]
    fn urls_and_paths_round_trip() {
        let path = Path::new("/tmp/a b/ü.html");
        assert_eq!(local_url(path), "chat://files/tmp/a%20b/%C3%BC.html");
        assert_eq!(local_path(&local_url(path)).as_deref(), Some(path));
        assert_eq!(local_path("file:///tmp/x.html?v=1#top").as_deref(), Some(Path::new("/tmp/x.html")));
        assert_eq!(local_path("chat://files/tmp/../etc/passwd"), None);
        assert_eq!(local_path("https://example.com/"), None);
    }

    #[test]
    fn serves_only_what_was_opened() {
        let base = std::env::temp_dir().join(format!("chat-served-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("site/css")).unwrap();
        std::fs::create_dir_all(base.join("secret")).unwrap();
        std::fs::write(base.join("site/index.html"), "<h1>hi</h1>").unwrap();
        std::fs::write(base.join("site/css/app.css"), "h1{}").unwrap();
        std::fs::write(base.join("secret/key"), "shh").unwrap();
        let base = dunce::canonicalize(&base).unwrap();
        let allowed = Allowed::default();
        allowed.allow_url(&local_url(&base.join("site/index.html")));

        assert_eq!(get(&allowed, &local_url(&base.join("site/index.html"))), (200, "text/html; charset=utf-8".into(), "<h1>hi</h1>".into()));
        assert_eq!(get(&allowed, &local_url(&base.join("site/css/app.css"))).1, "text/css; charset=utf-8");
        // A folder serves its index page.
        assert_eq!(get(&allowed, &local_url(&base.join("site"))).2, "<h1>hi</h1>");
        assert_eq!(get(&allowed, &local_url(&base.join("secret/key"))).0, 403);
        assert_eq!(get(&allowed, &local_url(&base.join("site/nope.js"))).0, 404);
        // Climbing out with `..` finds nothing.
        assert_eq!(get(&allowed, &format!("{}/../secret/key", local_url(&base.join("site")))).0, 404);
        // What was read is remembered, for reloading when it changes.
        assert!(allowed.was_served(&base.join("site/css/app.css")));
        assert!(!allowed.was_served(&base.join("secret/key")));
        assert_eq!(allowed.served_dirs().into_iter().collect::<Vec<_>>(), [base.join("site"), base.join("site/css")]);
        allowed.forget_served();
        assert!(!allowed.was_served(&base.join("site/index.html")));
        // Once its folder is opened too, a folder without an index lists what's in it.
        allowed.allow(&base);
        let (status, _, body) = get(&allowed, &local_url(&base.join("secret")));
        assert_eq!(status, 200);
        assert!(body.contains(">key</a>"), "{body}");
        // A webview that isn't a page reads nothing.
        register("page-test", Allowed::new([base.clone()]));
        let request = |url: &str| Request::builder().uri(url).body(Vec::new()).unwrap();
        assert_eq!(serve_for("ui", request(&local_url(&base.join("site/index.html")))).status().as_u16(), 403);
        assert_eq!(serve_for("page-test", request(&local_url(&base.join("site/index.html")))).status().as_u16(), 200);
        unregister("page-test");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn reads_addresses_as_people_type_them() {
        assert_eq!(normalize("", None), "about:blank");
        assert_eq!(normalize("https://example.com/a", None), "https://example.com/a");
        assert_eq!(normalize("localhost:3000", None), "http://localhost:3000");
        assert_eq!(normalize("127.0.0.1:8080/x", None), "http://127.0.0.1:8080/x");
        assert_eq!(normalize(":5173", None), "http://localhost:5173");
        assert_eq!(normalize("example.com", None), "https://example.com");
        assert_eq!(normalize("how do flexbox", None), "https://duckduckgo.com/?q=how+do+flexbox");
    }

    #[test]
    fn opens_paths_as_files() {
        let dir = std::env::temp_dir().join("chat browser test");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<p>hi</p>").unwrap();
        assert_eq!(normalize("index.html", Some(&dir)), local_url(&dir.join("index.html")));
        assert_eq!(normalize(&dir.join("index.html").to_string_lossy(), None), local_url(&dir.join("index.html")));
        if cfg!(windows) {
            assert_eq!(normalize("file:///C:/a%20b/c.html", None), "http://chat.files/C:/a%20b/c.html");
        } else {
            assert_eq!(normalize("file:///a%20b/c.html", None), "chat://files/a%20b/c.html");
            let home = chat_core::paths::home().unwrap();
            assert_eq!(normalize("~/", None), local_url(&home.join("")));
        }
    }

    #[test]
    fn lays_out_the_board() {
        let root = std::env::temp_dir().join(format!("chat-canvas-view-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = canvas::create(&root, "Recipe <app>", Platform::Mobile).unwrap();
        std::fs::write(dir.join("screens/home.html"), "<p>home</p>").unwrap();
        let mut c = canvas::load(&dir).unwrap();
        c.artboards = vec![
            canvas::Artboard { id: "home".into(), name: "Home".into(), file: "screens/home.html".into(), frame: None, x: None, y: None, place: Default::default() },
            canvas::Artboard { id: "recipe".into(), name: "Recipe".into(), file: "screens/recipe.html".into(), frame: Some("iphone-se".into()), x: None, y: None, place: Default::default() },
        ];
        c.start = Some("home".into());
        canvas::save(&dir, &c).unwrap();

        let board: serde_json::Value = serde_json::from_str(&board(&dir)).unwrap();
        assert_eq!(board["name"], "Recipe <app>");
        assert_eq!(board["start"], "home");
        assert_eq!(board["artboards"][0]["exists"], true);
        assert_eq!(board["artboards"][0]["url"], local_url(&dir.join("screens/home.html")));
        assert_eq!(board["artboards"][1]["exists"], false);
        assert_eq!(board["artboards"][1]["frame"]["id"], "iphone-se");

        let page = viewer(&dir, ":root{}");
        assert!(page.contains("<title>Recipe &lt;app&gt;</title>"));
        assert!(page.contains("window.__canvas") && !page.contains("{{"));
        // Served from its folder: the viewer, and the board at `?board`.
        let allowed = Allowed::new([root.clone()]);
        let (status, kind, _) = get(&allowed, &(local_url(&dir) + "/"));
        assert_eq!((status, kind.as_str()), (200, "text/html; charset=utf-8"));
        assert_eq!(get(&allowed, &(local_url(&dir) + "?board")).1, "application/json");
        std::fs::write(dir.join("canvas.json"), "{").unwrap();
        let broken: serde_json::Value = serde_json::from_str(&super::board(&dir)).unwrap();
        assert!(broken["problems"][0].as_str().unwrap().contains("isn't a canvas"));
        let _ = std::fs::remove_dir_all(root);
    }
}
