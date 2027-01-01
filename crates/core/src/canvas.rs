//! Prototyping canvases: boards of screens laid out like a design tool's
//! artboards, each screen a page of HTML at a device's size, linked into
//! flows. A canvas is a folder in its project, `.chat/canvases/<name>/`:
//!
//! - `canvas.json`: the board (see [`Canvas`]);
//! - `tokens.css`: the design tokens every screen shares;
//! - `kit.css`: the components screens are built from, styled by the tokens;
//! - `screens/*.html`: one page per artboard.
//!
//! The flow between screens lives in the screens themselves, as ordinary
//! links between their files: `<a href="recipe.html">` on the home screen
//! goes to the artboard whose file is `screens/recipe.html`. So the screens
//! work as plain pages in any browser, playing the prototype is just
//! following links, and the board draws its arrows from those same links, so
//! the two can't disagree.
//!
//! Canvases stay out of Git unless the user opts in: `.chat/canvases/` holds a
//! `.gitignore` that ignores everything, so the project's own isn't touched.
use serde::{Deserialize, Serialize};
use std::path::{Component, Path, PathBuf};

/// Where a project's canvases are.
pub const DIR: &str = ".chat/canvases";
/// How agents link to a canvas: `[its name](chat://canvas/<folder>)`. Drawn as
/// a chip with the canvas's name now, which opens its board.
pub const LINK: &str = "chat://canvas/";
pub const MANIFEST: &str = "canvas.json";
pub const TOKENS: &str = "tokens.css";
pub const KIT: &str = "kit.css";
/// Room between artboards placed in a row.
const GAP: f64 = 120.;
/// Room between artboards placed above and below each other: enough for a label.
const VGAP: f64 = 160.;

/// What's being designed: a phone app or a website, which decides the frames on offer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    Mobile,
    Web,
}

/// A size a screen is designed at.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Frame {
    pub id: &'static str,
    pub name: &'static str,
    pub width: f64,
    pub height: f64,
}

const fn frame(id: &'static str, name: &'static str, width: f64, height: f64) -> Frame {
    Frame { id, name, width, height }
}

/// Sizes in CSS pixels, as the devices' browsers report them.
const MOBILE: &[Frame] = &[
    frame("iphone-16", "iPhone 16", 393., 852.),
    frame("iphone-16-pro-max", "iPhone 16 Pro Max", 440., 956.),
    frame("iphone-se", "iPhone SE", 375., 667.),
    frame("pixel-9", "Pixel 9", 412., 915.),
    frame("galaxy-s24", "Galaxy S24", 360., 780.),
    frame("ipad-mini", "iPad mini", 744., 1133.),
];
const WEB: &[Frame] = &[
    frame("desktop", "Desktop", 1440., 900.),
    frame("laptop", "Laptop", 1280., 800.),
    frame("wide", "Wide", 1920., 1080.),
    frame("tablet", "Tablet", 768., 1024.),
    frame("mobile", "Mobile web", 390., 844.),
];

impl Platform {
    /// The frames this platform offers, the usual one first.
    pub fn frames(self) -> &'static [Frame] {
        match self {
            Platform::Mobile => MOBILE,
            Platform::Web => WEB,
        }
    }
    pub fn default_frame(self) -> &'static Frame {
        &self.frames()[0]
    }
    pub fn frame(self, id: &str) -> Option<&'static Frame> {
        self.frames().iter().find(|f| f.id == id)
    }
}

/// One screen on the board.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Artboard {
    /// What links and annotations call it: lowercase, with dashes.
    pub id: String,
    pub name: String,
    /// Its page, relative to the canvas folder: `screens/home.html`.
    pub file: String,
    /// One of the platform's frames; the canvas's own when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<String>,
    /// Where it sits on the board, in board pixels (screens are at their frame's
    /// size): left out, it's placed by `place`, or else in a row after the rest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// Where it sits next to another artboard, which stays right however big
    /// frames get: `"below": "checkout"`.
    #[serde(flatten)]
    pub place: Place,
}

/// An artboard's place beside another one, by that one's id. One at most.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Place {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right_of: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_of: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub below: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub above: Option<String>,
}

impl Place {
    /// The artboard it's placed beside, if any.
    pub fn anchor(&self) -> Option<&str> {
        [&self.right_of, &self.left_of, &self.below, &self.above].into_iter().find_map(|a| a.as_deref())
    }
}

/// A board, as `canvas.json` holds it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Canvas {
    pub name: String,
    pub platform: Platform,
    /// The frame artboards use unless they say otherwise.
    pub frame: String,
    /// Where a flow starts when played.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(default)]
    pub artboards: Vec<Artboard>,
}

/// Whether the row screen `r` was put in the row beside `anchor` (so a later
/// screen beside the same anchor goes after it, keeping the listed order).
fn pending_after(boards: &[Artboard], r: usize, anchor: usize) -> bool {
    let p = &boards[r].place;
    let id = &boards[anchor].id;
    p.right_of.as_ref() == Some(id) || p.below.as_ref() == Some(id) || p.above.as_ref() == Some(id)
}

/// A change made on the board itself, rather than by editing files.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "edit", rename_all = "snake_case")]
pub enum Edit {
    /// Design for the other platform: every screen takes its usual frame.
    Platform { platform: Platform },
    /// The frame every screen uses, or (given an artboard) just that one's;
    /// `None` puts an artboard back on the canvas's own.
    Frame { frame: Option<String>, artboard: Option<String> },
}

/// An artboard where it lands on the board, at its frame's size.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Placed<'a> {
    pub artboard: &'a Artboard,
    pub frame: &'static Frame,
    pub x: f64,
    pub y: f64,
}

impl Canvas {
    pub fn new(name: &str, platform: Platform) -> Self {
        Canvas {
            name: name.trim().to_string(),
            platform,
            frame: platform.default_frame().id.to_string(),
            start: None,
            artboards: Vec::new(),
        }
    }

    /// Make an edit, or say why it can't be made.
    pub fn apply(&mut self, edit: &Edit) -> Result<(), String> {
        match edit {
            Edit::Platform { platform } => {
                if *platform != self.platform {
                    self.platform = *platform;
                    self.frame = platform.default_frame().id.to_string();
                    for a in &mut self.artboards {
                        a.frame = None;
                    }
                }
            }
            Edit::Frame { frame, artboard } => {
                let frame = match frame {
                    Some(f) => Some(self.platform.frame(f).ok_or_else(|| format!("{f:?} isn't a {} frame.", self.platform_name()))?.id.to_string()),
                    None => None,
                };
                match artboard {
                    Some(id) => {
                        let canvas_frame = self.frame.clone();
                        let a = self.artboards.iter_mut().find(|a| &a.id == id).ok_or_else(|| format!("There's no artboard {id:?}."))?;
                        // The canvas's own frame needs no saying.
                        a.frame = frame.filter(|f| *f != canvas_frame);
                    }
                    None => self.frame = frame.ok_or("The canvas needs a frame.")?,
                }
            }
        }
        Ok(())
    }

    /// The frame an artboard is drawn in: its own, the canvas's, or the platform's usual one.
    pub fn frame_of(&self, artboard: &Artboard) -> &'static Frame {
        artboard
            .frame
            .as_deref()
            .and_then(|f| self.platform.frame(f))
            .or_else(|| self.platform.frame(&self.frame))
            .unwrap_or_else(|| self.platform.default_frame())
    }

    /// Every artboard where it goes: as placed, or else in a row to the right
    /// of the rest, in the order they're listed.
    ///
    /// The board is a grid. Screens without a place form the main row, left
    /// to right in the order they're listed; `right_of`/`left_of` put one in
    /// the row beside another. `below`/`above` stack one in another's column,
    /// and a screen below one that's below X joins X's column too, so a whole
    /// branch stays together. Columns are as wide as their widest screen, so
    /// everything lines up. The first screen (the start, or the first listed)
    /// has no column: what's placed above or below it joins the row after it.
    /// `x`/`y` place a screen exactly, outside the grid.
    pub fn placed(&self) -> Vec<Placed<'_>> {
        let boards = &self.artboards;
        let index = |id: &str| boards.iter().position(|a| a.id == id);
        let fixed = |i: usize| boards[i].x.is_some();
        let first = self
            .start
            .as_deref()
            .and_then(index)
            .filter(|&i| !fixed(i))
            .or_else(|| (0..boards.len()).find(|&i| !fixed(i)));
        // The row screen a stacked screen's column hangs from, following
        // `below`/`above` up the branch; `None` if it's in the row itself.
        let stack = |i: usize| -> Option<(usize, bool)> {
            let p = &boards[i].place;
            let down = p.below.is_some();
            let mut at = index(p.below.as_deref().or(p.above.as_deref())?)?;
            let mut seen = vec![i];
            loop {
                if seen.contains(&at) || fixed(at) {
                    return None;
                }
                seen.push(at);
                let q = &boards[at].place;
                match q.below.as_deref().or(q.above.as_deref()).and_then(index) {
                    Some(next) => at = next,
                    None => break,
                }
            }
            (Some(at) != first).then_some((at, down))
        };
        // The row: unplaced screens in order, then screens beside others
        // (and the first screen's branches) where they belong.
        let mut row: Vec<usize> = Vec::new();
        let mut pending: Vec<usize> = Vec::new();
        for i in 0..boards.len() {
            if fixed(i) || stack(i).is_some() {
                continue;
            }
            if boards[i].place.anchor().is_some() { pending.push(i) } else { row.push(i) }
        }
        let column_of = |i: usize, row: &[usize]| row.iter().position(|&r| r == i || stack(i).is_some_and(|(root, _)| root == r));
        loop {
            let before = pending.len();
            pending.retain(|&i| {
                let p = &boards[i].place;
                let left = p.left_of.is_some();
                let Some(anchor) = p.anchor().and_then(index) else { return true };
                match column_of(anchor, &row) {
                    Some(c) => {
                        // After the anchor, and after anything already put after it.
                        let mut at = if left { c } else { c + 1 };
                        if !left {
                            while at < row.len() && pending_after(boards, row[at], anchor) {
                                at += 1;
                            }
                        }
                        row.insert(at, i);
                        false
                    }
                    None => true,
                }
            });
            if pending.len() == before {
                break;
            }
        }
        // Anchored on nothing placed (unknown, or a loop): at the end of the row.
        row.extend(pending);

        let mut at: Vec<Option<(f64, f64)>> = vec![None; boards.len()];
        for i in 0..boards.len() {
            if let Some(x) = boards[i].x {
                at[i] = Some((x, boards[i].y.unwrap_or(0.)));
            }
        }
        let mut x = 0.;
        for &r in &row {
            let below: Vec<usize> = (0..boards.len()).filter(|&i| stack(i) == Some((r, true))).collect();
            let above: Vec<usize> = (0..boards.len()).filter(|&i| stack(i) == Some((r, false))).collect();
            let width = std::iter::once(r).chain(below.iter().copied()).chain(above.iter().copied()).map(|i| self.frame_of(&boards[i]).width).fold(0., f64::max);
            at[r] = Some((x, 0.));
            let mut y = self.frame_of(&boards[r]).height + VGAP;
            for &i in &below {
                at[i] = Some((x, y));
                y += self.frame_of(&boards[i]).height + VGAP;
            }
            let mut y = 0.;
            for &i in &above {
                y -= self.frame_of(&boards[i]).height + VGAP;
                at[i] = Some((x, y));
            }
            x += width + GAP;
        }
        boards
            .iter()
            .zip(at)
            .map(|(a, p)| {
                let (x, y) = p.unwrap_or((x, 0.));
                Placed { artboard: a, frame: self.frame_of(a), x, y }
            })
            .collect()
    }

    /// What's wrong with the board, as the agent should hear it; empty when nothing is.
    pub fn problems(&self, dir: &Path) -> Vec<String> {
        let mut problems = Vec::new();
        if self.platform.frame(&self.frame).is_none() {
            problems.push(format!("Frame {:?} isn't a {} frame; use one of {}.", self.frame, self.platform_name(), self.frame_ids()));
        }
        let mut seen = Vec::new();
        for a in &self.artboards {
            if !valid_id(&a.id) {
                problems.push(format!("Artboard id {:?} should be lowercase letters, digits and dashes.", a.id));
            }
            if seen.contains(&&a.id) {
                problems.push(format!("Two artboards share the id {:?}.", a.id));
            }
            seen.push(&a.id);
            if let Some(f) = a.frame.as_deref().filter(|f| self.platform.frame(f).is_none()) {
                problems.push(format!("Artboard {:?} has frame {f:?}, which isn't a {} frame; use one of {}.", a.id, self.platform_name(), self.frame_ids()));
            }
            match inside(dir, &a.file) {
                None => problems.push(format!("Artboard {:?} has file {:?}, which must be a relative path inside the canvas folder.", a.id, a.file)),
                Some(path) if !path.is_file() => problems.push(format!("Artboard {:?} points to {}, which doesn't exist yet.", a.id, a.file)),
                Some(_) => {}
            }
        }
        let known = |id: &str| self.artboards.iter().any(|a| a.id == id);
        for a in &self.artboards {
            let p = &a.place;
            let given = [&p.right_of, &p.left_of, &p.below, &p.above].into_iter().filter(|x| x.is_some()).count();
            if given > 1 {
                problems.push(format!("Artboard {:?} is placed beside more than one artboard; give one of right_of, left_of, below or above.", a.id));
            }
            if let Some(anchor) = p.anchor() {
                if anchor == a.id {
                    problems.push(format!("Artboard {:?} is placed beside itself.", a.id));
                } else if !known(anchor) {
                    problems.push(format!("Artboard {:?} is placed beside {anchor:?}, but there's no such artboard.", a.id));
                } else if a.x.is_some() {
                    problems.push(format!("Artboard {:?} has both x and a place beside {anchor:?}; x wins, so drop one.", a.id));
                }
            }
        }
        // Screens on top of each other, with room for the labels above them.
        let placed = self.placed();
        for (i, p) in placed.iter().enumerate() {
            for q in &placed[i + 1..] {
                let apart = p.x + p.frame.width <= q.x || q.x + q.frame.width <= p.x || p.y + p.frame.height <= q.y - 32. || q.y + q.frame.height <= p.y - 32.;
                if !apart {
                    problems.push(format!(
                        "Artboards {:?} and {:?} overlap on the board; move one (x/y, or right_of/below…).",
                        p.artboard.id, q.artboard.id
                    ));
                }
            }
        }
        for a in &self.artboards {
            let Some(html) = inside(dir, &a.file).and_then(|p| std::fs::read_to_string(p).ok()) else { continue };
            for page in page_links(&html, &a.file) {
                if self.artboards.iter().any(|b| same_file(&b.file, &page)) {
                    continue;
                }
                problems.push(if dir.join(&page).is_file() {
                    format!("Artboard {:?} links to {page}, which isn't a screen on the canvas; add an artboard for it.", a.id)
                } else {
                    format!("Artboard {:?} links to {page}, which doesn't exist.", a.id)
                });
            }
        }
        if let Some(start) = self.start.as_deref().filter(|s| !known(s)) {
            problems.push(format!("The flow starts at {start:?}, but there's no such artboard."));
        }
        problems
    }

    fn platform_name(&self) -> &'static str {
        match self.platform {
            Platform::Mobile => "mobile",
            Platform::Web => "web",
        }
    }

    fn frame_ids(&self) -> String {
        self.platform.frames().iter().map(|f| f.id).collect::<Vec<_>>().join(", ")
    }
}

/// The values of an attribute in a page's markup, in order: `name="…"` or
/// `name='…'`, with or without spaces around the `=`. Enough for the
/// attributes a screen links with, without a parser.
fn attribute_values<'a>(html: &'a str, name: &str) -> Vec<&'a str> {
    let mut values = Vec::new();
    let mut rest = html;
    while let Some(at) = rest.find(name) {
        // A whole attribute name, not the end of a longer one (`xhref`).
        let whole = rest[..at].chars().next_back().is_none_or(char::is_whitespace);
        rest = &rest[at + name.len()..];
        let Some(value) = rest.trim_start().strip_prefix('=').map(str::trim_start) else { continue };
        let Some(quote) = value.chars().next().filter(|q| *q == '"' || *q == '\'') else { continue };
        let body = &value[1..];
        let Some(end) = body.find(quote) else { break };
        if whole {
            values.push(body[..end].trim());
        }
        rest = &body[end + 1..];
    }
    values
}

/// A path inside the canvas folder, tidied: `./a/../screens/x.html` →
/// `screens/x.html`; `None` if it climbs out.
fn tidy(path: &Path) -> Option<String> {
    let mut parts: Vec<&str> = Vec::new();
    for c in path.components() {
        match c {
            Component::Normal(p) => parts.push(p.to_str()?),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Whether two paths in the canvas folder are the same file.
fn same_file(a: &str, b: &str) -> bool {
    tidy(Path::new(a)).is_some_and(|a| Some(a) == tidy(Path::new(b)))
}

/// The pages of the canvas a screen links to: its `href`s to HTML files,
/// resolved against the screen's own folder, as paths in the canvas folder
/// (`screens/recipe.html`), each once. Links elsewhere (other sites, `#…`
/// anchors, absolute paths, out of the canvas folder) aren't the flow's.
pub fn page_links(html: &str, screen_file: &str) -> Vec<String> {
    let base = Path::new(screen_file).parent().unwrap_or(Path::new(""));
    let mut pages: Vec<String> = Vec::new();
    for href in attribute_values(html, "href") {
        let href = href.split(['?', '#']).next().unwrap_or_default();
        let lower = href.to_ascii_lowercase();
        if href.is_empty() || href.starts_with('/') || href.contains(':') || !(lower.ends_with(".html") || lower.ends_with(".htm")) {
            continue;
        }
        if let Some(page) = tidy(&base.join(href))
            && !pages.contains(&page)
        {
            pages.push(page);
        }
    }
    pages
}

/// The artboards a screen links to, by id, in the order its links appear.
pub fn screen_links(html: &str, screen_file: &str, artboards: &[Artboard]) -> Vec<String> {
    page_links(html, screen_file).into_iter().filter_map(|page| artboards.iter().find(|a| same_file(&a.file, &page)).map(|a| a.id.clone())).collect()
}

/// An artboard id: lowercase letters, digits and dashes, starting with a letter.
pub fn valid_id(id: &str) -> bool {
    id.chars().next().is_some_and(|c| c.is_ascii_lowercase()) && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// `name` as a folder or artboard id: `Recipe App!` → `recipe-app`.
pub fn slug(name: &str) -> String {
    let mut slug = String::new();
    for c in name.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            slug.push(c);
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-').to_string();
    if slug.chars().next().is_some_and(|c| c.is_ascii_lowercase()) { slug } else { format!("canvas-{slug}").trim_end_matches('-').to_string() }
}

/// A path the canvas names, if it stays inside the canvas folder.
pub fn inside(dir: &Path, relative: &str) -> Option<PathBuf> {
    let path = Path::new(relative);
    let plain = path.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    (plain && !relative.is_empty()).then(|| dir.join(path))
}

/// Where a project's canvases are kept.
pub fn canvases_dir(root: &Path) -> PathBuf {
    root.join(DIR)
}

/// Read a canvas from its folder.
pub fn load(dir: &Path) -> Result<Canvas, String> {
    let text = std::fs::read_to_string(dir.join(MANIFEST)).map_err(|e| format!("Can't read {}: {e}", dir.join(MANIFEST).display()))?;
    serde_json::from_str(&text).map_err(|e| format!("{MANIFEST} isn't a canvas: {e}"))
}

pub fn save(dir: &Path, canvas: &Canvas) -> std::io::Result<()> {
    let mut text = serde_json::to_string_pretty(canvas).map_err(std::io::Error::other)?;
    text.push('\n');
    std::fs::write(dir.join(MANIFEST), text)
}

/// The folder name of the canvas a `chat://canvas/<folder>` link points to.
pub fn linked(url: &str) -> Option<&str> {
    url.strip_prefix(LINK).map(|folder| folder.trim_end_matches('/')).filter(|folder| !folder.is_empty())
}

/// The canvas in `dir` as an agent should hear about it: what it is, its
/// screens in order with where each leads, and what's wrong.
pub fn describe(dir: &Path, shown_as: &str) -> String {
    let canvas = match load(dir) {
        Ok(c) => c,
        Err(why) => return format!("The canvas at {shown_as} can't be read: {why}"),
    };
    let frame = canvas.platform.frame(&canvas.frame).map_or(canvas.frame.as_str(), |f| f.name);
    let mut text = format!("Canvas “{}” ({} app, {frame}) at {shown_as}.", canvas.name, canvas.platform_name());
    if let Some(folder) = dir.file_name().and_then(|f| f.to_str()).filter(|f| valid_id(f)) {
        text.push_str(&format!("\nWhenever you tell the user about it, link it as [{}]({LINK}{folder}).", canvas.name.replace(['[', ']'], "")));
    }
    if canvas.artboards.is_empty() {
        text.push_str("\nNo screens yet.");
    } else {
        text.push_str("\nScreens, in order:");
        for a in &canvas.artboards {
            let html = inside(dir, &a.file).and_then(|p| std::fs::read_to_string(p).ok());
            let leads = html.as_deref().map(|h| screen_links(h, &a.file, &canvas.artboards)).unwrap_or_default();
            let mut line = format!("\n- {} “{}” — {}", a.id, a.name, a.file);
            if a.frame.is_some() {
                line.push_str(&format!(" [{}]", canvas.frame_of(a).name));
            }
            if canvas.start.as_deref() == Some(a.id.as_str()) {
                line.push_str(" (start)");
            }
            if html.is_none() {
                line.push_str(" (file not written yet)");
            } else if !leads.is_empty() {
                line.push_str(&format!(" → {}", leads.join(", ")));
            }
            text.push_str(&line);
        }
    }
    let problems = canvas.problems(dir);
    if problems.is_empty() {
        text.push_str("\nNo problems.");
    } else {
        text.push_str("\nProblems to fix:");
        for p in problems {
            text.push_str(&format!("\n- {p}"));
        }
    }
    text
}

/// Make an edit to the canvas in `dir` and save it.
pub fn edit(dir: &Path, edit: &Edit) -> Result<(), String> {
    let mut canvas = load(dir)?;
    canvas.apply(edit)?;
    save(dir, &canvas).map_err(|e| format!("Couldn't save {MANIFEST}: {e}"))
}

/// The project's canvases by folder name, each read or why it couldn't be.
pub fn list(root: &Path) -> Vec<(String, Result<Canvas, String>)> {
    let Ok(read) = std::fs::read_dir(canvases_dir(root)) else { return Vec::new() };
    let mut found: Vec<_> = read
        .flatten()
        .filter(|e| e.path().join(MANIFEST).is_file())
        .map(|e| (e.file_name().to_string_lossy().into_owned(), load(&e.path())))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    found
}

/// Keep canvases out of Git unless the user has said otherwise: once there's
/// a `.gitignore` in the canvases folder (even one they've edited), it stays.
fn keep_out_of_git(canvases: &Path) -> std::io::Result<()> {
    let ignore = canvases.join(".gitignore");
    if !ignore.exists() {
        std::fs::write(ignore, "# Prototyping canvases stay out of Git. Delete this file to commit them.\n*\n")?;
    }
    Ok(())
}

/// The tokens a new canvas starts with: what every screen's look comes from.
pub const STARTER_TOKENS: &str = include_str!("canvas/tokens.css");
/// The component kit every canvas gets.
pub const STARTER_KIT: &str = include_str!("canvas/kit.css");
/// How an agent makes a canvas: the framework it designs within.
pub const RULES: &str = include_str!("canvas/prototype.md");

/// The command that asks for a prototype: `/prototype <what to design>`.
pub const COMMAND: &str = "prototype";
pub const COMMAND_SUMMARY: &str = "Design screens on a canvas you can click through";

/// What the agent is sent for `/prototype <brief>`: the framework, then the
/// brief. `None` if `text` isn't the command.
pub fn expand_command(text: &str) -> Option<String> {
    let rest = text.trim_start().strip_prefix('/')?.strip_prefix(COMMAND)?;
    if rest.chars().next().is_some_and(|c| !c.is_whitespace()) {
        return None;
    }
    let brief = rest.trim();
    let ask = if brief.is_empty() { "Ask the user what to design, then follow the framework." } else { brief };
    Some(format!("{RULES}\n---\n\nPrototype this, following the framework above:\n\n{ask}"))
}

/// The canvas a name or path stands for in a project: its folder, by the
/// folder's name, the canvas's own name, or a path to it.
pub fn find(root: &Path, which: &str) -> Option<PathBuf> {
    let which = which.trim();
    let path = Path::new(which);
    let candidates = [path.to_path_buf(), root.join(path), canvases_dir(root).join(which), canvases_dir(root).join(slug(which))];
    if let Some(dir) = candidates.into_iter().find(|d| d.join(MANIFEST).is_file()) {
        return Some(dir);
    }
    list(root)
        .into_iter()
        .find(|(_, c)| c.as_ref().is_ok_and(|c| c.name.eq_ignore_ascii_case(which)))
        .map(|(folder, _)| canvases_dir(root).join(folder))
}

/// Make a new, empty canvas in the project: its folder, manifest and tokens.
/// Its folder is named for it, with a number added if that's taken.
pub fn create(root: &Path, name: &str, platform: Platform) -> std::io::Result<PathBuf> {
    let canvases = canvases_dir(root);
    std::fs::create_dir_all(&canvases)?;
    keep_out_of_git(&canvases)?;
    let base = slug(name);
    let mut dir = canvases.join(&base);
    let mut n = 2;
    while dir.exists() {
        dir = canvases.join(format!("{base}-{n}"));
        n += 1;
    }
    std::fs::create_dir_all(dir.join("screens"))?;
    save(&dir, &Canvas::new(name, platform))?;
    std::fs::write(dir.join(TOKENS), STARTER_TOKENS)?;
    std::fs::write(dir.join(KIT), STARTER_KIT)?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("chat-canvas-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn board(id: &str, x: Option<f64>) -> Artboard {
        Artboard { id: id.into(), name: id.into(), file: format!("screens/{id}.html"), frame: None, x, y: None, place: Place::default() }
    }

    #[test]
    fn slugs_names() {
        assert_eq!(slug("Recipe App!"), "recipe-app");
        assert_eq!(slug("  Checkout — v2 "), "checkout-v2");
        assert_eq!(slug("2024 plan"), "canvas-2024-plan");
        assert_eq!(slug("!!!"), "canvas");
        assert!(valid_id("recipe-detail") && !valid_id("Recipe") && !valid_id("1st") && !valid_id(""));
    }

    #[test]
    fn platforms_offer_their_own_frames() {
        assert_eq!(Platform::Mobile.default_frame().id, "iphone-16");
        assert_eq!(Platform::Web.default_frame().id, "desktop");
        assert!(Platform::Mobile.frame("desktop").is_none());
        assert_eq!(Platform::Web.frame("tablet").map(|f| f.width), Some(768.));
    }

    #[test]
    fn places_by_hand_outside_the_grid() {
        let mut canvas = Canvas::new("Recipes", Platform::Mobile);
        canvas.artboards = vec![board("home", None), board("detail", Some(5000.)), board("cook", None)];
        canvas.artboards[0].frame = Some("iphone-se".into());
        canvas.artboards[1].y = Some(-300.);
        let placed: Vec<_> = canvas.placed().iter().map(|p| (p.artboard.id.as_str(), p.x, p.y, p.frame.id)).collect();
        // `detail` is where it was put; the row runs on without it.
        assert_eq!(placed, [("home", 0., 0., "iphone-se"), ("detail", 5000., -300., "iphone-16"), ("cook", 375. + GAP, 0., "iphone-16")]);
        // Put on top of the row, it's reported.
        canvas.artboards[1].x = Some(100.);
        canvas.artboards[1].y = None;
        assert!(canvas.problems(Path::new("/nope")).iter().any(|p| p.contains("\"home\" and \"detail\" overlap")));
        assert!(Canvas::new("x", Platform::Web).placed().is_empty());
    }

    #[test]
    fn places_artboards_on_a_grid() {
        let mut canvas = Canvas::new("Shop", Platform::Mobile);
        let beside = |id: &str, place: Place| Artboard { place, ..board(id, None) };
        let below = |id: &str| Place { below: Some(id.into()), ..Place::default() };
        canvas.artboards = vec![
            board("home", None),
            board("cart", None),
            // Listed before what it's under: still in that screen's column.
            beside("error", below("pay")),
            board("pay", None),
            beside("promo", Place { above: Some("cart".into()), ..Place::default() }),
            beside("empty", below("cart")),
            // Under a screen that's under cart: cart's column, further down.
            beside("empty-help", below("empty")),
            // The first screen has no column: its branch joins the row after it.
            beside("onboarding", below("home")),
            beside("receipt", Place { right_of: Some("pay".into()), ..Place::default() }),
        ];
        canvas.artboards[1].frame = Some("iphone-16-pro-max".into());
        let at: std::collections::HashMap<_, _> = canvas.placed().iter().map(|p| (p.artboard.id.clone(), (p.x, p.y))).collect();
        let (w, h, wide, tall) = (393., 852., 440., 956.);
        assert_eq!(at["home"], (0., 0.));
        assert_eq!(at["onboarding"], (w + GAP, 0.));
        let cart = 2. * (w + GAP);
        assert_eq!(at["cart"], (cart, 0.));
        assert_eq!(at["promo"], (cart, -VGAP - h));
        assert_eq!(at["empty"], (cart, tall + VGAP));
        assert_eq!(at["empty-help"], (cart, tall + VGAP + h + VGAP));
        // Columns are as wide as their widest screen, so the next lines up.
        let pay = cart + wide + GAP;
        assert_eq!(at["pay"], (pay, 0.));
        assert_eq!(at["error"], (pay, h + VGAP));
        assert_eq!(at["receipt"], (pay + w + GAP, 0.));
        assert!(canvas.problems(Path::new("/nope")).iter().all(|p| !p.contains("overlap")));

        // Wider frames keep the grid: nothing piles up.
        canvas.apply(&Edit::Platform { platform: Platform::Web }).unwrap();
        let at: std::collections::HashMap<_, _> = canvas.placed().iter().map(|p| (p.artboard.id.clone(), (p.x, p.y))).collect();
        assert_eq!(at["error"], (3. * (1440. + GAP), 900. + VGAP));

        // A loop of anchors, an unknown one, and overlapping screens are reported.
        canvas.artboards = vec![
            board("a", None),
            beside("b", Place { below: Some("c".into()), ..Place::default() }),
            beside("c", Place { below: Some("b".into()), ..Place::default() }),
            beside("d", Place { below: Some("ghost".into()), right_of: Some("a".into()), ..Place::default() }),
            board("e", Some(10.)),
            board("f", Some(20.)),
        ];
        assert_eq!(canvas.placed().len(), 6);
        let problems = canvas.problems(Path::new("/nope")).join("\n");
        for expected in ["placed beside more than one", "Artboards \"e\" and \"f\" overlap"] {
            assert!(problems.contains(expected), "missing {expected:?} in:\n{problems}");
        }
        canvas.artboards = vec![beside("c", Place { below: Some("ghost".into()), ..Place::default() })];
        assert!(canvas.problems(Path::new("/nope")).join("\n").contains("placed beside \"ghost\", but there's no such artboard"));
        // What an agent writes reads back as placed.
        let a: Artboard = serde_json::from_str(r#"{"id":"x","name":"X","file":"screens/x.html","below":"home"}"#).unwrap();
        assert_eq!(a.place.anchor(), Some("home"));
        assert_eq!(serde_json::to_value(&a).unwrap()["below"], "home");
    }

    #[test]
    fn creates_a_canvas_kept_out_of_git() {
        let root = temp_root("create");
        let dir = create(&root, "Recipe app", Platform::Mobile).unwrap();
        assert_eq!(dir, root.join(".chat/canvases/recipe-app"));
        assert!(dir.join("screens").is_dir() && dir.join(TOKENS).is_file() && dir.join(KIT).is_file());
        // Found by folder, by its own name, and by path.
        for which in ["recipe-app", "Recipe App", dir.to_str().unwrap(), ".chat/canvases/recipe-app"] {
            assert_eq!(find(&root, which), Some(dir.clone()), "{which}");
        }
        assert_eq!(find(&root, "nope"), None);
        assert_eq!(load(&dir).unwrap(), Canvas::new("Recipe app", Platform::Mobile));
        let ignore = std::fs::read_to_string(root.join(".chat/canvases/.gitignore")).unwrap();
        assert!(ignore.lines().any(|l| l == "*"));
        // A second of the same name gets a folder of its own.
        assert_eq!(create(&root, "Recipe app", Platform::Web).unwrap(), root.join(".chat/canvases/recipe-app-2"));
        // A user's own .gitignore there is left alone.
        std::fs::write(root.join(".chat/canvases/.gitignore"), "# committed\n").unwrap();
        create(&root, "Other", Platform::Web).unwrap();
        assert_eq!(std::fs::read_to_string(root.join(".chat/canvases/.gitignore")).unwrap(), "# committed\n");
        assert_eq!(list(&root).iter().map(|(n, c)| (n.as_str(), c.is_ok())).collect::<Vec<_>>(), [("other", true), ("recipe-app", true), ("recipe-app-2", true)]);
        // Git agrees, where it's installed.
        if std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).status().is_ok_and(|s| s.success()) {
            std::fs::write(root.join(".chat/canvases/.gitignore"), "*\n").unwrap();
            let out = std::process::Command::new("git").args(["status", "--porcelain", "--untracked-files=all"]).current_dir(&root).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), "");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn reads_the_flow_out_of_screens() {
        let html = r##"<a href="recipe.html">Open</a>
            <a href='./cart.html?from=home#top'>Cart</a> <a href="#ingredients">Jump down</a>
            <a href="https://example.com/x.html">Elsewhere</a> <link href="../tokens.css" rel="stylesheet">
            <a xhref="nope.html"></a><a href = "../screens/settings.htm">Settings</a>
            <a href="recipe.html">Again</a> <a href="../../outside.html">Out</a> <a href="/abs.html">Abs</a>"##;
        assert_eq!(page_links(html, "screens/home.html"), ["screens/recipe.html", "screens/cart.html", "screens/settings.htm"]);
        let mut boards = vec![board("recipe", None), board("cart", None)];
        boards[1].file = "./screens/cart.html".into();
        // A page with no artboard isn't a link the board knows.
        assert_eq!(screen_links(html, "screens/home.html", &boards), ["recipe", "cart"]);
    }

    #[test]
    fn describes_a_canvas_for_the_agent() {
        let root = temp_root("describe");
        let dir = create(&root, "Recipes", Platform::Mobile).unwrap();
        assert!(describe(&dir, "x").ends_with("No screens yet.\nNo problems."));
        std::fs::write(dir.join("screens/home.html"), r#"<a href="recipe.html">Open</a>"#).unwrap();
        let mut canvas = load(&dir).unwrap();
        canvas.artboards = vec![board("home", None), Artboard { frame: Some("iphone-se".into()), ..board("recipe", None) }];
        canvas.start = Some("home".into());
        save(&dir, &canvas).unwrap();
        let text = describe(&dir, ".chat/canvases/recipes");
        assert!(text.starts_with("Canvas “Recipes” (mobile app, iPhone 16) at .chat/canvases/recipes."), "{text}");
        assert!(text.contains("link it as [Recipes](chat://canvas/recipes)."), "{text}");
        assert_eq!(linked("chat://canvas/recipes"), Some("recipes"));
        assert_eq!((linked("chat://canvas/"), linked("chat://thread/1")), (None, None));
        assert!(text.contains("- home “home” — screens/home.html (start) → recipe"), "{text}");
        assert!(text.contains("- recipe “recipe” — screens/recipe.html [iPhone SE] (file not written yet)"), "{text}");
        assert!(text.contains("Problems to fix:\n- Artboard \"recipe\" points to screens/recipe.html, which doesn't exist yet."), "{text}");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn expands_the_prototype_command() {
        let sent = expand_command("/prototype  screens for a recipe app ").unwrap();
        assert!(sent.starts_with("# Prototyping on a canvas"));
        assert!(sent.ends_with("Prototype this, following the framework above:\n\nscreens for a recipe app"));
        assert!(expand_command("/prototype").unwrap().contains("Ask the user what to design"));
        assert_eq!(expand_command("/prototypes x"), None);
        assert_eq!(expand_command("make a /prototype"), None);
        assert_eq!(expand_command("/review"), None);
    }

    #[test]
    fn edits_platform_and_frames() {
        let mut canvas = Canvas::new("Shop", Platform::Mobile);
        canvas.artboards = vec![board("home", None), board("cart", None)];
        let frame = |f: &str, a: Option<&str>| Edit::Frame { frame: Some(f.into()), artboard: a.map(Into::into) };

        canvas.apply(&frame("iphone-se", Some("cart"))).unwrap();
        assert_eq!(canvas.frame_of(&canvas.artboards[1]).id, "iphone-se");
        // Setting an artboard to the canvas's own frame clears its override.
        canvas.apply(&frame("iphone-16", Some("cart"))).unwrap();
        assert_eq!(canvas.artboards[1].frame, None);
        canvas.apply(&frame("pixel-9", None)).unwrap();
        assert_eq!(canvas.frame, "pixel-9");
        assert!(canvas.apply(&frame("desktop", None)).unwrap_err().contains("isn't a mobile frame"));
        assert!(canvas.apply(&frame("iphone-se", Some("nope"))).unwrap_err().contains("no artboard"));
        assert!(canvas.apply(&Edit::Frame { frame: None, artboard: None }).is_err());

        canvas.apply(&frame("iphone-se", Some("home"))).unwrap();
        canvas.apply(&Edit::Platform { platform: Platform::Web }).unwrap();
        assert_eq!((canvas.platform, canvas.frame.as_str(), canvas.artboards[0].frame.clone()), (Platform::Web, "desktop", None));

        // What the board sends reads as an edit.
        let sent: Edit = serde_json::from_str(r#"{"edit":"frame","frame":"laptop","artboard":"home"}"#).unwrap();
        assert_eq!(sent, frame("laptop", Some("home")));
        let sent: Edit = serde_json::from_str(r#"{"edit":"platform","platform":"mobile"}"#).unwrap();
        assert_eq!(sent, Edit::Platform { platform: Platform::Mobile });
    }

    #[test]
    fn says_what_is_wrong_with_a_board() {
        let root = temp_root("problems");
        let dir = create(&root, "Shop", Platform::Web).unwrap();
        std::fs::write(dir.join("screens/home.html"), "<p>home</p>").unwrap();
        let mut canvas = load(&dir).unwrap();
        canvas.artboards = vec![board("home", None), board("home", None), board("Cart", None), Artboard { file: "../../secret.html".into(), ..board("pay", None) }];
        canvas.artboards[0].frame = Some("iphone-16".into());
        std::fs::write(dir.join("screens/home.html"), r#"<a href="nowhere.html">Go</a> <a href="extra.html">Extra</a>"#).unwrap();
        std::fs::write(dir.join("screens/extra.html"), "").unwrap();
        canvas.start = Some("intro".into());
        let problems = canvas.problems(&dir).join("\n");
        for expected in [
            "Artboard \"home\" has frame \"iphone-16\", which isn't a web frame",
            "Two artboards share the id \"home\"",
            "Artboard id \"Cart\" should be lowercase",
            "Artboard \"Cart\" points to screens/Cart.html, which doesn't exist yet",
            "must be a relative path inside the canvas folder",
            "Artboard \"home\" links to screens/nowhere.html, which doesn't exist",
            "Artboard \"home\" links to screens/extra.html, which isn't a screen on the canvas",
            "The flow starts at \"intro\"",
        ] {
            assert!(problems.contains(expected), "missing {expected:?} in:\n{problems}");
        }
        canvas.artboards.truncate(1);
        canvas.artboards[0].frame = None;
        std::fs::write(dir.join("screens/home.html"), r#"<a href="home.html">Again</a>"#).unwrap();
        canvas.start = Some("home".into());
        assert_eq!(canvas.problems(&dir), Vec::<String>::new());
        // What's saved reads back the same.
        save(&dir, &canvas).unwrap();
        assert_eq!(load(&dir).unwrap(), canvas);
        let _ = std::fs::remove_dir_all(root);
    }
}
