//! The pinned chat tab: the thread's transcript above the composer.
use super::ui::*;
use super::*;
use crate::{
    agent::{Answer, Kind, QuestionKind, Status},
    icons::Glyph,
    menu::{Entry, Item},
    model::{Ask, AskOutcome, Permission, Subagent, ToolCall},
};
use gpui_component::{Icon, IconName, scroll::ScrollableElement, input::Input, tooltip::Tooltip};

/// The transcript and composer share one readable column.
const COLUMN: f32 = 760.;
/// How much of a tool's output an opened tool call shows: the end, where results are.
const TOOL_OUTPUT_LINES: usize = 200;

/// The file a link points at, and the 1-based lines it names, if any:
/// `file://` URLs and paths, absolute or relative to `root`, ending in
/// `:12`, `:12:3`, `:12-20`, `#L12` or `#L12-L20`.
fn link_path(url: &str, root: Option<&Path>) -> Option<(PathBuf, Option<(usize, usize)>)> {
    let raw = url.strip_prefix("file://").unwrap_or(url);
    let (raw, anchor) = match raw.split_once('#') {
        Some((p, a)) => (p, Some(a)),
        None => (raw, None),
    };
    let raw = raw.split('?').next().unwrap_or(raw);
    let mut raw = percent_decode(raw);
    if let Some(rest) = raw.strip_prefix("~/")
        && let Ok(home) = std::env::var("HOME")
    {
        raw = format!("{home}/{rest}");
    }
    if raw.is_empty() || raw.contains("://") {
        return None;
    }
    let resolve = |p: &str| -> PathBuf {
        let p = Path::new(p);
        match root {
            Some(root) if p.is_relative() => root.join(p),
            _ => p.to_path_buf(),
        }
    };
    let mut lines = anchor.and_then(anchor_lines);
    // A trailing `:line`, `:line:col` or `:line-line`, unless it's the file's name.
    let mut candidate = raw.as_str();
    let mut suffix = Vec::new();
    for _ in 0..2 {
        if resolve(candidate).exists() {
            break;
        }
        match candidate.rsplit_once(':') {
            Some((head, tail)) if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit() || b == b'-') => {
                suffix.insert(0, tail);
                candidate = head;
            }
            _ => break,
        }
    }
    if lines.is_none()
        && let Some(first) = suffix.first()
    {
        lines = line_range(first);
    }
    Some((resolve(candidate), lines))
}

/// `12` or `12-20` as a range of lines.
fn line_range(s: &str) -> Option<(usize, usize)> {
    let (a, b) = s.split_once('-').unwrap_or((s, s));
    let a: usize = a.parse().ok().filter(|&n| n > 0)?;
    let b = b.parse::<usize>().unwrap_or(a).max(a);
    Some((a, b))
}

/// GitHub's `L12` or `L12-L20` anchors.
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

/// When something happened, as briefly as it can be told from now: the time of
/// day today, then "Yesterday", then the date.
fn clock(at_ms: i64, now: chrono::DateTime<chrono::Local>) -> String {
    use chrono::{Datelike, TimeZone};
    let Some(at) = chrono::Local.timestamp_millis_opt(at_ms).single() else { return String::new() };
    let time = at.format("%-I:%M %p");
    let (day, today) = (at.date_naive(), now.date_naive());
    if day == today {
        time.to_string()
    } else if today.pred_opt() == Some(day) {
        format!("Yesterday {time}")
    } else if day.year() == today.year() {
        format!("{} · {time}", at.format("%b %-d"))
    } else {
        format!("{} · {time}", at.format("%b %-d, %Y"))
    }
}

/// How long something took: `42s`, `3m 05s`, `1h 12m`.
fn duration(ms: u64) -> String {
    let secs = ms / 1000;
    match secs {
        0..60 => format!("{secs}s"),
        60..3600 => format!("{}m {:02}s", secs / 60, secs % 60),
        _ => format!("{}h {:02}m", secs / 3600, secs % 3600 / 60),
    }
}

/// A quiet line of metadata under a message or turn.
fn meta(colors: Palette, text: String) -> Div {
    div().text_size(px(crate::theme::scaled_ui(11.))).text_color(rgb(colors.quiet)).child(text)
}

/// Agent thought updates often arrive as short lines separated by blank lines.
/// Empty lines are spacing, not another selectable update.
fn thought_lines(text: &str) -> Vec<SharedString> {
    let lines = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| SharedString::from(line.to_string()))
        .collect::<Vec<_>>();
    if lines.is_empty() { vec![SharedString::default()] } else { lines }
}

/// Thinking and tool calls: what the activity setting folds or hides. Edits
/// that carry a diff are results, so they stay.
fn is_activity(block: &Block) -> bool {
    match block {
        Block::Thought(_) => true,
        // A subagent is work handed off, not a step: it stays in view.
        Block::Tool(tool) => tool.diffs.is_empty() && tool.subagent.is_none(),
        _ => false,
    }
}

/// Each run of consecutive activity blocks, as `start..end`.
fn activity_runs(blocks: &[Block]) -> Vec<std::ops::Range<usize>> {
    let mut runs = Vec::new();
    let mut start = None;
    for (i, block) in blocks.iter().enumerate() {
        match (is_activity(block), start) {
            (true, None) => start = Some(i),
            (false, Some(s)) => {
                runs.push(s..i);
                start = None;
            }
            _ => {}
        }
    }
    if let Some(s) = start {
        runs.push(s..blocks.len());
    }
    runs
}

/// A choice's mark: a round one for pick-one, a square one for pick-any.
fn mark(colors: Palette, square: bool, on: bool) -> Div {
    div()
        .size(px(13.))
        .flex_shrink_0()
        .flex()
        .items_center()
        .justify_center()
        .rounded(if square { px(3.) } else { px(7.) })
        .border_1()
        .border_color(rgb(if on { colors.blue } else { colors.quiet }))
        .when(on, |s| s.bg(rgb(colors.blue)))
        .when(on && square, |s| s.child(icon(IconName::Check).size(px(10.)).text_color(rgb(colors.primary_text))))
        .when(on && !square, |s| s.child(div().size(px(5.)).rounded(px(3.)).bg(rgb(colors.primary_text))))
}

/// "Question: answer", the question muted.
fn span_pair(colors: Palette, name: &str, answer: &str) -> Div {
    row()
        .items_start()
        .gap_1()
        .child(div().flex_shrink_0().text_color(rgb(colors.muted)).child(format!("{name}:")))
        .child(div().flex_1().min_w_0().child(answer.to_string()))
}

/// One line for a run of activity, in the order things first happened:
/// "Ran 5 commands, read 4 files", "Read md.rs, ran 8 commands, 1 failed".
fn activity_summary(blocks: &[Block]) -> String {
    #[derive(PartialEq)]
    enum Part {
        Thought,
        Tool(Kind),
    }
    let mut parts: Vec<(Part, usize)> = Vec::new();
    let mut read: Option<String> = None;
    let mut failed = 0;
    for block in blocks {
        let part = match block {
            Block::Thought(_) => Part::Thought,
            Block::Tool(tool) => {
                if tool.status == Status::Failed {
                    failed += 1;
                }
                match tool.kind {
                    Kind::Think => Part::Thought,
                    Kind::Read => {
                        read = tool.locations.first().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
                        Part::Tool(Kind::Read)
                    }
                    Kind::Search | Kind::Execute | Kind::Fetch => Part::Tool(tool.kind),
                    _ => Part::Tool(Kind::Other),
                }
            }
            _ => continue,
        };
        match parts.iter_mut().find(|(p, _)| *p == part) {
            Some((_, n)) => *n += 1,
            None => parts.push((part, 1)),
        }
    }
    let count = |n: usize, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    let mut words: Vec<String> = parts
        .into_iter()
        .map(|(part, n)| match part {
            Part::Thought => "thought".to_string(),
            Part::Tool(Kind::Read) => match (n, &read) {
                (1, Some(name)) => format!("read {name}"),
                _ => format!("read {}", count(n, "file", "files")),
            },
            Part::Tool(Kind::Search) => format!("ran {}", count(n, "search", "searches")),
            Part::Tool(Kind::Execute) => format!("ran {}", count(n, "command", "commands")),
            Part::Tool(Kind::Fetch) => format!("fetched {}", count(n, "page", "pages")),
            Part::Tool(_) => format!("used {}", count(n, "tool", "tools")),
        })
        .collect();
    if failed > 0 {
        words.push(format!("{failed} failed"));
    }
    let mut line = words.join(", ");
    if let Some(first) = line.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    line
}

/// What a subagent was sent to do, as its call names it.
fn subagent_title(tool: &ToolCall) -> String {
    if tool.title.trim().is_empty() { "Subagent".to_string() } else { tool.title.clone() }
}

/// A subagent's state: a spinner while it works, a mark once it's done.
pub(super) fn subagent_mark(colors: Palette, status: Status) -> AnyElement {
    match status {
        Status::Running => spinner(colors).into_any_element(),
        Status::Failed => icon(IconName::CircleX).size(px(13.)).text_color(rgb(colors.red)).into_any_element(),
        Status::Done => icon(Glyph::Subagent).size(px(13.)).text_color(rgb(colors.blue)).into_any_element(),
        Status::Pending => icon(Glyph::Subagent).size(px(13.)).text_color(rgb(colors.quiet)).into_any_element(),
    }
}

/// The key a subagent's open tool calls and folds are kept under, apart from
/// any thread's: a thread's key is its small id, this one has the top bit set.
pub(super) fn subagent_scope(thread: usize, id: &str) -> usize {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (thread, id).hash(&mut hasher);
    (hasher.finish() as usize) | (1 << (usize::BITS - 1))
}

/// Chips for dropped or pasted paths, a space after each. A path `keep` copies
/// (see `agent::keep_dropped_image`) is a chip for the copy under its own name,
/// sent whole as pasted images are, since only that attaches it as an image.
fn dropped_paths(paths: &[PathBuf], root: Option<&Path>, keep: impl Fn(&Path) -> Option<PathBuf>) -> super::composer::Draft {
    let mut draft = super::composer::Draft::default();
    for path in paths {
        draft.push_chip(match keep(path) {
            Some(copy) => FileMention {
                label: path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned(),
                ..super::mentions::path_mention(&copy, None)
            },
            None => super::mentions::path_mention(path, root),
        });
        draft.push_text(" ");
    }
    draft
}

/// What a mention becomes when the composer's text leaves it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Mentions {
    /// Its name, as in a thread's title.
    Names,
    /// Its path, so the agent knows where the file is.
    Paths,
    /// A chip link the transcript draws as it looked in the composer.
    Chips,
}

/// Backslash-escape what Markdown would otherwise read as syntax.
fn escape_markdown(text: &str) -> String {
    text.chars().fold(String::new(), |mut out, c| {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>') {
            out.push('\\');
        }
        out.push(c);
        out
    })
}

/// The composer's text with each chip written out as `mode` says.
pub(super) fn replace_file_mentions(draft: &super::composer::Draft, mode: Mentions) -> String {
    draft.render(|mention| match mode {
        Mentions::Names => mention.label.clone(),
        Mentions::Paths => mention.sent.clone(),
        Mentions::Chips => format!("[{}](<chip:{}|{}>)", escape_markdown(&mention.label), mention.icon, mention.reference.replace(['<', '>', '\n'], "")),
    })
}

/// A quiet control in the composer's footer: glyph and current value.
fn option(colors: Palette, id: &'static str, glyph: impl Into<Icon>, text: impl Into<SharedString>, tip: &'static str) -> Stateful<Div> {
    option_face(colors, id, glyph, text, tip, false).rounded(px(5.)).hover(|s| s.bg(rgb(colors.hover)).text_color(rgb(colors.text)))
}

/// An option's look without its shape or hover, which `option` and `segment` add.
/// While its menu is `open` it has no tooltip, which would sit over the menu.
fn option_face(colors: Palette, id: &'static str, glyph: impl Into<Icon>, text: impl Into<SharedString>, tip: &'static str, open: bool) -> Stateful<Div> {
    row()
        .id(id)
        .h(px(24.))
        .max_w(px(200.))
        .px(px(7.))
        .gap(px(5.))
        .text_size(px(crate::theme::scaled_ui(12.)))
        .text_color(rgb(colors.muted))
        .cursor_pointer()
        .child(icon(glyph).size(px(13.)))
        .child(div().truncate().child(text.into()))
        .when(!open, |s| s.tooltip(move |w, cx| Tooltip::new(tip).build(w, cx)))
}

/// An `option` as one part of a pill of them: the pill draws the fill, and the
/// outer ends of the first and last are rounded to its shape.
fn segment(colors: Palette, option: Stateful<Div>, first: bool, last: bool) -> Stateful<Div> {
    option
        .when(first, |s| s.rounded_l_full().pl(px(9.)))
        .when(last, |s| s.rounded_r_full().pr(px(9.)))
        .hover(|s| s.bg(rgb(colors.popover_hover)).text_color(rgb(colors.text)))
}

/// A menu of everything a session setting can be, the current value checked.
/// Descriptions are left out where the names say enough, as for models.
pub(super) fn choices(setting: &Setting, weak: WeakEntity<Workspace>, describe: bool) -> Vec<Entry> {
    let mut entries = vec![Entry::Label(setting.name.clone().into())];
    for choice in &setting.choices {
        let (weak, id, value) = (weak.clone(), setting.id.clone(), choice.id.clone());
        let mut item = Item::new(choice.name.clone()).checked(choice.id == setting.current).on_click(move |_, cx| {
            let _ = weak.update(cx, |s, cx| s.set_setting(id.clone(), value.clone(), cx));
        });
        if describe && let Some(detail) = &choice.detail {
            item = item.description(detail.clone());
        }
        entries.push(Entry::Item(item));
    }
    entries
}

/// A comment being written: the chip it becomes, what it's about, the part
/// of a thread's transcript it quotes (kept lit), its field, and where the
/// pointer was when it was opened, for a box away from the transcript.
pub(super) struct PendingComment {
    base: FileMention,
    about: String,
    span: Option<(usize, super::select::Point2, super::select::Point2)>,
    input: Entity<InputState>,
    at: Option<Point<Pixels>>,
}

impl PendingComment {
    /// Whether the box shows by its quote in the transcript.
    pub(super) fn in_transcript(&self) -> bool {
        self.span.is_some()
    }
    pub(super) fn at(&self) -> Option<Point<Pixels>> {
        self.at
    }
    pub(super) fn span(&self) -> Option<(super::select::Point2, super::select::Point2)> {
        self.span.map(|(_, a, b)| (a, b))
    }
}

/// The comments in a sent message's chips: `[label](<chip:icon|comment:…>)`.
/// Their references are escaped, so a `>` ends one.
pub(super) fn sent_comments(text: &str) -> impl Iterator<Item = super::mentions::Comment> + '_ {
    text.match_indices("|comment:").filter_map(move |(at, _)| {
        let rest = &text[at + 1..];
        super::mentions::Comment::from_reference(&rest[..rest.find('>')?])
    })
}

/// The chat column, which takes files dropped on it, and its composer, which shows it will.
const CHAT_DROP: &str = "chat-drop";

impl Workspace {
    /// Dropped or pasted files and folders, as chips at the caret.
    pub(super) fn insert_dropped_paths(&mut self, paths: &[PathBuf], window: &mut Window, cx: &mut Context<Self>) {
        let root = self.current_project().path.as_deref();
        let draft = dropped_paths(paths, root, crate::agent::keep_dropped_image);
        self.composer.update(cx, |input, cx| {
            if !draft.is_empty() {
                input.insert_content(draft, cx);
            }
            input.focus(window, cx);
        });
    }

    /// Files copied in Finder go into the message as chips, as if dropped. An
    /// image on the clipboard goes in as a chip for a copy of it in the images
    /// folder, unless the text beside it is what was meant.
    fn paste_image(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let files = crate::pasteboard::files();
        if !files.is_empty() {
            self.insert_dropped_paths(&files, window, cx);
            return true;
        }
        let text = cx.read_from_clipboard().and_then(|item| item.text());
        if text.as_deref().is_some_and(crate::pasteboard::prefers_text) {
            return false;
        }
        let Some(path) = crate::pasteboard::image(cx).and_then(|(bytes, ext)| crate::agent::store_image(&bytes, ext)) else {
            return false;
        };
        let added = FileMention {
            image: Some(path.clone()),
            ..super::mentions::mention("Pasted image", super::mentions::sent_path(&path, None), super::mentions::icon_path(&path, false))
        };
        self.insert_mention(added, window, cx);
        true
    }

    /// Put a snippet's chip at the composer's caret, on the chat tab.
    pub(super) fn insert_mention(&mut self, added: FileMention, window: &mut Window, cx: &mut Context<Self>) {
        self.place_mention(added, window, cx);
        self.active = 0;
        self.composer.update(cx, |input, cx| input.focus(window, cx));
        cx.notify();
    }

    /// Put a chip at the composer's caret, staying on the tab that's showing.
    pub(super) fn place_mention(&mut self, added: FileMention, _: &mut Window, cx: &mut Context<Self>) {
        let mut draft = super::composer::Draft::chip(added);
        draft.push_text(" ");
        self.composer.update(cx, |input, cx| input.insert_content(draft, cx));
        cx.notify();
    }

    /// ⌘ L or the Comment button: open a box to comment on the selected lines
    /// of a file or diff, or else the transcript's selected text. What's
    /// selected stays lit while the box is open.
    pub(super) fn add_to_chat(&mut self, _: &AddToChat, window: &mut Window, cx: &mut Context<Self>) {
        // From a detached file: the composer is in the main window, so it's done there.
        if let Some(main) = self.main_window.filter(|main| *main != window.window_handle()) {
            let this = cx.weak_entity();
            let (picked, lines) = (self.picked_lines(cx), self.line_selection.clone());
            cx.defer(move |cx| {
                let _ = main.update(cx, |_, window, cx| {
                    window.activate_window();
                    let _ = this.update(cx, |s, cx| s.open_comment(picked.or(lines), true, window, cx));
                });
            });
            return;
        }
        let picked = self.picked_lines(cx);
        let lines = picked.or_else(|| self.line_selection.clone()).or_else(|| self.code_text_lines());
        self.open_comment(lines, false, window, cx);
    }

    /// The lines selected in the file being edited, if it's showing.
    fn picked_lines(&self, cx: &App) -> Option<panes::LineSelection> {
        match self.tabs.get(self.active).map(|t| &t.kind) {
            Some(TabKind::File(path)) if self.editing(path) => self.edit_selection(path, cx),
            _ => None,
        }
    }

    /// Open the comment box over `lines`, or else the transcript's selection.
    fn open_comment(&mut self, lines: Option<panes::LineSelection>, elsewhere: bool, window: &mut Window, cx: &mut Context<Self>) {
        let (base, about, span) = match lines.and_then(|lines| self.lines_mention(&lines)) {
            Some(mention) => {
                let about = mention.label.clone();
                (mention, about, None)
            }
            None => {
                let selection = self.selection.borrow();
                let Some(text) = selection.text().filter(|t| !t.trim().is_empty()) else {
                    drop(selection);
                    cx.notify();
                    return;
                };
                let span = selection.quoted_span().zip(self.current_thread().map(|t| t.id)).map(|((a, b), t)| (t, a, b));
                (super::mentions::quote_mention(&text), text, span)
            }
        };
        self.selection.borrow_mut().clear();
        self.code_text.borrow_mut().clear();
        let input = cx.new(|cx| InputState::new(window, cx).multi_line(true).auto_grow(2, 8).placeholder("Add a comment…"));
        input.update(cx, |i, cx| i.focus(window, cx));
        // Off the transcript the box shows where the pointer is, by what was picked.
        let at = (!elsewhere).then(|| window.mouse_position());
        self.comment = Some(PendingComment { base, about, span, input, at });
        cx.notify();
    }

    /// Put the comment in the draft as a chip, and close the box. With
    /// nothing written there's nothing to add.
    pub(super) fn submit_comment(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pending) = &self.comment else { return };
        let text = pending.input.read(cx).value().to_string();
        if text.trim().is_empty() {
            return;
        }
        let Some(pending) = self.comment.take() else { return };
        let span = pending.span.map(|(_, a, b)| (a, b));
        let added = super::mentions::comment_mention(pending.base, &pending.about, &text, span);
        // Marked in the transcript while the chip stays in the draft; once
        // sent, the message's chip keeps it marked.
        if let Some((thread, start, end)) = pending.span {
            self.quote_marks.push(super::select::QuoteMark { thread, sent: added.sent.clone(), start, end });
        }
        self.line_selection = None;
        self.place_mention(added, window, cx);
    }

    /// Let the comment box go, unless something has been written in it.
    pub(super) fn close_comment(&mut self, force: bool, cx: &mut Context<Self>) {
        let written = self.comment.as_ref().is_some_and(|c| !c.input.read(cx).value().trim().is_empty());
        if self.comment.is_some() && (force || !written) {
            self.comment = None;
            cx.notify();
        }
    }

    /// The comment box: a field, and the button to add it below.
    pub(super) fn comment_box(&self, pending: &PendingComment, cx: &mut Context<Self>) -> Stateful<Div> {
        let colors = palette(cx);
        col()
            .id("comment-box")
            .key_context("CommentBox")
            .occlude()
            .w(px(340.))
            .p(px(10.))
            .gap(px(8.))
            .rounded(px(10.))
            .bg(rgb(colors.popover))
            .border_1()
            .border_color(rgb(colors.popover_border))
            .shadow_lg()
            .font_family(crate::theme::ui_font())
            .text_size(px(crate::theme::scaled_ui(13.)))
            .debug_selector(|| "comment-box".into())
            // A click anywhere in it is a click in its field.
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|s, _, window, cx| {
                    cx.stop_propagation();
                    if let Some(c) = &s.comment {
                        c.input.update(cx, |i, cx| i.focus(window, cx));
                    }
                }),
            )
            // Clicking elsewhere lets an empty box go.
            .on_mouse_down_out(cx.listener(|s, _, _, cx| s.close_comment(false, cx)))
            // ↵ adds it. It's bound to the field's Enter, which comes before keys.
            .capture_action(cx.listener(|s, _: &gpui_component::input::Enter, window, cx| {
                cx.stop_propagation();
                s.submit_comment(window, cx);
            }))
            // ⇧ ↵, bound to nothing, is a new line.
            .capture_key_down(cx.listener(|s, e: &KeyDownEvent, window, cx| {
                let m = e.keystroke.modifiers;
                if e.keystroke.key == "enter" && m.shift && !(m.platform || m.control || m.alt) {
                    cx.stop_propagation();
                    if let Some(c) = &s.comment {
                        c.input.update(cx, |i, cx| i.insert("\n", window, cx));
                    }
                }
            }))
            .capture_action(cx.listener(|s, _: &gpui_component::input::Escape, _, cx| {
                cx.stop_propagation();
                s.close_comment(true, cx);
            }))
            .child(Input::new(&pending.input).appearance(false).p_0())
            .child(
                row().child(
                    div()
                        .id("comment-add")
                        .h(px(24.))
                        .px(px(10.))
                        .flex()
                        .items_center()
                        .rounded(px(6.))
                        .bg(rgb(colors.blue))
                        .text_color(rgb(colors.primary_text))
                        .text_size(px(crate::theme::scaled_ui(12.)))
                        .font_weight(FontWeight::MEDIUM)
                        .cursor_pointer()
                        .child("Comment")
                        .on_click(cx.listener(|s, _, window, cx| s.submit_comment(window, cx))),
                ),
            )
    }

    /// Hand the transcript the parts of this thread commented on, so they draw
    /// tinted rose with a flag at their end: those in the draft, those in
    /// messages already sent, and, lit as selected, the one being written.
    fn mark_quotes(&self, thread: usize, colors: Palette, cx: &App) {
        let chips = self.composer.read(cx).chips();
        // The composer shows this thread's draft once it has been put back.
        let live = self.draft_owner == Some(thread) && !self.restore_draft;
        let rose = Hsla::from(rgb(colors.rose));
        let quote = |start, end| super::select::Quote { start, end, tint: rose.opacity(0.2), badge: rose, glyph: Hsla::from(rgb(colors.panel)), flag: true };
        let mut quotes: Vec<_> = self
            .quote_marks
            .iter()
            .filter(|m| live && m.thread == thread && chips.iter().any(|c| c.sent == m.sent))
            .map(|m| quote(m.start, m.end))
            .collect();
        if let Some(t) = self.projects[self.project].threads.iter().find(|t| t.id == thread) {
            let sent = t.blocks.iter().filter_map(|b| match b {
                crate::model::Block::User(m) => Some(m.text.as_ref()),
                _ => None,
            });
            let queued = t.queued.iter().map(|q| q.shown.as_ref());
            for text in sent.chain(queued) {
                quotes.extend(sent_comments(text).filter_map(|c| c.span).map(|(a, b)| quote(a, b)));
            }
        }
        if let Some((t, start, end)) = self.comment.as_ref().and_then(|c| c.span)
            && t == thread
        {
            quotes.push(super::select::Quote { tint: Hsla::from(rgb(colors.blue)).opacity(0.28), flag: false, ..quote(start, end) });
        }
        self.selection.borrow_mut().quotes = quotes;
    }

    /// The floating "Comment" button over a selection.
    pub(super) fn add_to_chat_button(&self, id: &'static str, cx: &mut Context<Self>) -> Stateful<Div> {
        let colors = palette(cx);
        row()
            .id(id)
            .occlude()
            .h(px(26.))
            .px_2()
            .gap(px(6.))
            .rounded(px(6.))
            .bg(rgb(colors.popover))
            .border_1()
            .border_color(rgb(colors.popover_border))
            .shadow_md()
            .cursor_pointer()
            .font_family(crate::theme::ui_font())
            .text_size(px(crate::theme::scaled_ui(12.)))
            .hover(|s| s.bg(rgb(colors.hover)))
            .child(icon(Glyph::Message).size(px(12.)))
            .child("Comment")
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_click(cx.listener(|s, _, window, cx| s.add_to_chat(&AddToChat, window, cx)))
    }

    /// What you sent, rendered as Markdown with mentions as chips, as it looked when typed.
    fn user_block(&self, colors: Palette, thread: usize, block: usize, message: &crate::model::Message, now: chrono::DateTime<chrono::Local>, on_link: &md::OnLink) -> Div {
        let bubble = div()
            .px_3()
            .py(px(9.))
            .rounded(px(8.))
            .border_1()
            .border_color(rgb(colors.border))
            .bg(rgb(colors.panel))
            .child(md::render(
                SharedString::from(format!("user-{thread}-{block}")),
                &message.text,
                md::Breaks::Hard,
                colors,
                mono(),
                px(crate::theme::mono_size()),
                Some((self.selection.clone(), block)),
                Some(on_link.clone()),
            ));
        col()
            .mt_2()
            .gap_1()
            .child(bubble)
            .when_some(message.at, |s, at| s.child(meta(colors, clock(at, now)).px_1()))
    }

    fn queued_block(&self, colors: Palette, n: usize, text: &SharedString) -> Div {
        col()
            .mt_2()
            .px_3()
            .py(px(9.))
            .gap_1()
            .rounded(px(8.))
            .border_1()
            .border_color(rgb(colors.border))
            .bg(rgb(colors.panel))
            .child(div().text_size(px(crate::theme::scaled_ui(11.))).text_color(rgb(colors.quiet)).child("Queued"))
            .child(md::render(SharedString::from(format!("queued-{n}")), text, md::Breaks::Hard, colors, mono(), px(crate::theme::mono_size()), None, None))
    }

    /// Thought progress stays one row tall. Each short vertical marker stands
    /// for one update; hovering a marker makes its update the persistent one.
    fn thought_block(&self, colors: Palette, thread: usize, block: usize, text: &str, cx: &mut Context<Self>) -> Div {
        let lines = thought_lines(text);
        let key = (thread, block);
        let selected = self
            .thought_selection
            .get(&key)
            .copied()
            .unwrap_or(lines.len() - 1)
            .min(lines.len() - 1);
        let mut markers = row().h(px(16.)).gap(px(2.)).flex_shrink_0();
        for i in 0..lines.len() {
            markers = markers.child(
                row()
                    .id(SharedString::from(format!("thought-{thread}-{block}-{i}")))
                    .w(px(5.))
                    .h_full()
                    .justify_center()
                    .cursor_pointer()
                    .child(
                        div()
                            .w(px(2.))
                            .h_full()
                            .rounded_full()
                            .bg(rgb(if i == selected { colors.muted } else { colors.border })),
                    )
                    .on_mouse_move(cx.listener(move |s, _, _, cx| {
                        if s.thought_selection.get(&key).copied() != Some(i) {
                            s.thought_selection.insert(key, i);
                            cx.notify();
                        }
                    })),
            );
        }
        row()
            .h(px(25.))
            .gap(px(8.))
            .items_center()
            .text_size(px(crate::theme::scaled_ui(12.5)))
            .text_color(rgb(colors.muted))
            .child(markers)
            .child(one_line(lines[selected].clone(), 19.).flex_1().min_w_0())
    }

    /// A file path as a mono name and a quiet folder, relative to the project:
    /// as wide as it needs, up to `max`, past which it ends in an ellipsis.
    fn path_label(&self, window: &Window, colors: Palette, path: &Path, max: Pixels) -> Div {
        let relative = self.current_project().relative(path).to_string_lossy().into_owned();
        let (name, dir) = split_path(&relative);
        let shown = if dir.is_empty() { name.to_string() } else { format!("{name}  {dir}") };
        let width = (text_width_in(window, &shown, crate::theme::mono_size(), mono()) + px(2.)).min(max);
        let dir = (!dir.is_empty()).then(|| (SharedString::from(dir.to_string()), Hsla::from(rgb(colors.quiet))));
        line_with_detail(name.to_string(), dir, 18.).w(width).flex_shrink_0().mono_font().text_size(px(crate::theme::mono_size()))
    }

    /// One line per tool call: what ran, on what, and how it went. A call that
    /// edited files gets a line per file instead, each opening its diff.
    fn tool_block(&self, window: &Window, colors: Palette, thread: usize, index: usize, tool: &ToolCall, cx: &mut Context<Self>) -> Div {
        let (glyph, verb): (Icon, _) = match tool.kind {
            Kind::Think => (Glyph::Brain.into(), "Thought"),
            Kind::Read => (Glyph::FileText.into(), "Read"),
            Kind::Search => (IconName::Search.into(), "Searched"),
            Kind::Execute => (Glyph::Terminal.into(), "Ran"),
            Kind::Edit => (Glyph::Pencil.into(), "Edited"),
            Kind::Delete => (IconName::Delete.into(), "Deleted"),
            Kind::Move => (Glyph::FileText.into(), "Moved"),
            Kind::Fetch => (IconName::Globe.into(), "Fetched"),
            Kind::Other => (Glyph::Plug.into(), "Used"),
        };
        let mark = |glyph: Icon| match tool.status {
            Status::Running => spinner(colors).into_any_element(),
            Status::Failed => icon(IconName::CircleX).size(px(13.)).text_color(rgb(colors.red)).into_any_element(),
            Status::Pending => icon(glyph).size(px(13.)).text_color(rgb(colors.quiet)).into_any_element(),
            Status::Done => icon(glyph)
                .size(px(13.))
                .text_color(rgb(if tool.kind == Kind::Edit { colors.amber } else { colors.quiet }))
                .into_any_element(),
        };
        if let Some(sub) = &tool.subagent {
            return self.subagent_line(colors, index, tool, sub, cx);
        }
        if !tool.diffs.is_empty() {
            let mut lines = col();
            for (i, diff) in tool.diffs.iter().enumerate() {
                let (adds, dels) = crate::model::count(diff.old.as_deref().unwrap_or(""), &diff.new);
                let path = diff.path.clone();
                lines = lines.child(
                    row()
                        .id(("edit", index * 1000 + i))
                        .h(px(28.))
                        .mx(px(-8.))
                        .px_2()
                        .gap(px(7.))
                        .rounded(px(5.))
                        .text_size(px(crate::theme::scaled_ui(12.5)))
                        .cursor_pointer()
                        .hover(|s| s.bg(rgb(colors.hover)))
                        .child(mark(Glyph::Pencil.into()))
                        .child(div().text_color(rgb(colors.muted)).child(match (tool.status, diff.old.is_some()) {
                            (Status::Pending, _) => "Wants to edit",
                            (Status::Failed, _) => "Didn't edit",
                            (_, false) => "Created",
                            _ => "Edited",
                        }))
                        .child(self.path_label(window, colors, &diff.path, px(COLUMN - 240.)))
                        .child(stat(colors, adds as u32, dels as u32))
                        .on_mouse_down(MouseButton::Right, {
                            let path = path.clone();
                            cx.listener(move |s, e: &MouseDownEvent, window, cx| s.diff_menu(path.clone(), e.position, window, cx))
                        })
                        .on_click(cx.listener(move |s, _, _, cx| s.open(TabKind::Diff(path.clone()), cx))),
                );
            }
            return lines;
        }
        // Command output and the like: its last line says how the call went.
        // Images it returned are drawn, not shown as their markdown.
        let (output, pictures) = output_images(&tool.output);
        let output = output.trim_end();
        let detail = match output.lines().last().map(str::trim).filter(|l| !l.is_empty()) {
            Some(last) => last.to_string(),
            None if pictures.len() == 1 => "1 image".to_string(),
            None if !pictures.is_empty() => format!("{} images", pictures.len()),
            None => String::new(),
        };
        let key = (thread, index);
        let open = self.open_tools.contains(&key);
        // Thoughts are prose; everything else names a command, file or query.
        let prose = tool.kind == Kind::Think;
        let group = SharedString::from(format!("tool-{thread}-{index}"));
        let line = row()
            .id(("tool", index))
            .group(group.clone())
            .h(px(26.))
            .mx(px(-8.))
            .px_2()
            .gap(px(7.))
            .rounded(px(5.))
            .text_size(px(crate::theme::scaled_ui(12.5)))
            .text_color(rgb(colors.muted))
            .cursor_pointer()
            .hover(|s| s.bg(rgb(colors.hover)))
            .when(open, |s| s.bg(rgb(colors.hover)))
            .child(mark(glyph))
            .child(div().flex_shrink_0().child(verb))
            .child(
                line_with_detail(
                    tool.title.clone(),
                    (!detail.is_empty()).then(|| (SharedString::from(detail), Hsla::from(rgb(colors.quiet)))),
                    18.,
                )
                .flex_1()
                .min_w_0()
                .text_color(rgb(colors.text))
                .when(!prose, |s| s.mono_font().text_size(px(crate::theme::mono_size()))),
            )
            // The chevron shows on hover, and stays while the call is open.
            .child(
                div()
                    .flex_shrink_0()
                    .when(!open, |s| s.opacity(0.).group_hover(group, |s| s.opacity(1.)))
                    .child(icon(if open { IconName::ChevronDown } else { IconName::ChevronRight }).size(px(12.)).text_color(rgb(colors.quiet))),
            )
            .on_click(cx.listener(move |s, _, _, cx| {
                if !s.open_tools.remove(&key) {
                    s.open_tools.insert(key);
                }
                cx.notify();
            }));
        if !open {
            return div().child(line);
        }
        // Opened: the whole command, wrapped, and what it printed.
        let mut lines = output.lines().map(super::syntax::expand_tabs).collect::<Vec<_>>();
        let hidden = lines.len().saturating_sub(TOOL_OUTPUT_LINES);
        lines.drain(..hidden);
        col().child(line).child(
            col()
                .mt_1()
                .mb_2()
                .ml(px(20.))
                .rounded(px(6.))
                .border_1()
                .border_color(rgb(colors.row_border))
                .bg(rgb(colors.panel))
                .overflow_hidden()
                .child(
                    div()
                        .px_3()
                        .py_2()
                        .text_size(px(crate::theme::scaled_ui(12.)))
                        .line_height(relative(1.5))
                        .when(!prose, |s| s.mono_font().text_size(px(crate::theme::mono_size())))
                        .child(tool.title.clone()),
                )
                .when(!lines.is_empty(), |s| {
                    s.child(
                        div()
                            .id(("tool-output", index))
                            .max_h(px(260.))
                            .overflow_scroll()
                            .px_3()
                            .py_2()
                            .border_t_1()
                            .border_color(rgb(colors.row_border))
                            .mono_font()
                            .text_size(px(crate::theme::mono_size()))
                            .line_height(relative(1.5))
                            .text_color(rgb(colors.muted))
                            .when(hidden > 0, |s| {
                                s.child(div().text_color(rgb(colors.quiet)).child(format!("… {hidden} earlier lines")))
                            })
                            .children(lines.into_iter().map(|l| div().whitespace_nowrap().min_h(px(4.)).child(l))),
                    )
                })
                .when(!pictures.is_empty(), |s| {
                    s.child(
                        div()
                            .flex()
                            .flex_wrap()
                            .gap_2()
                            .px_3()
                            .py_2()
                            .border_t_1()
                            .border_color(rgb(colors.row_border))
                            .children(pictures.into_iter().enumerate().map(|(n, path)| {
                                let open = path.clone();
                                div()
                                    .id(("tool-image", index * 100 + n))
                                    .w(px(TOOL_IMAGE.0))
                                    .h(px(TOOL_IMAGE.1))
                                    .rounded(px(5.))
                                    .overflow_hidden()
                                    .border_1()
                                    .border_color(rgb(colors.border))
                                    .bg(rgb(colors.background))
                                    .cursor_pointer()
                                    .hover(|s| s.border_color(rgb(colors.quiet)))
                                    .tooltip({
                                        let tip = super::tilde(&path);
                                        move |w, cx| Tooltip::new(tip.clone()).build(w, cx)
                                    })
                                    .child(img(path).size_full().object_fit(ObjectFit::Contain))
                                    .on_click(cx.listener(move |s, _, _, cx| s.open(TabKind::File(open.clone()), cx)))
                            })),
                    )
                }),
        )
    }

    /// A subagent in the transcript: its task and how far it got, opening its
    /// own transcript in a tab.
    fn subagent_line(&self, colors: Palette, index: usize, tool: &ToolCall, sub: &Subagent, cx: &mut Context<Self>) -> Div {
        let steps = crate::model::tools(&sub.blocks).len();
        let detail = match steps {
            0 => String::new(),
            1 => "1 step".to_string(),
            n => format!("{n} steps"),
        };
        let id = tool.id.clone();
        let group = SharedString::from(format!("subagent-{index}"));
        div().child(
            row()
                .id(("subagent", index))
                .group(group.clone())
                .h(px(26.))
                .mx(px(-8.))
                .px_2()
                .gap(px(7.))
                .rounded(px(5.))
                .text_size(px(crate::theme::scaled_ui(12.5)))
                .text_color(rgb(colors.muted))
                .cursor_pointer()
                .hover(|s| s.bg(rgb(colors.hover)))
                .child(subagent_mark(colors, if tool.working() { Status::Running } else { tool.status }))
                .child(div().flex_shrink_0().child(sub.kind.clone().unwrap_or_else(|| "Subagent".into())))
                .child(
                    line_with_detail(
                        subagent_title(tool),
                        (!detail.is_empty()).then(|| (SharedString::from(detail), Hsla::from(rgb(colors.quiet)))),
                        18.,
                    )
                    .flex_1()
                    .min_w_0()
                    .text_color(rgb(colors.text)),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .opacity(0.)
                        .group_hover(group, |s| s.opacity(1.))
                        .child(icon(IconName::ExternalLink).size(px(12.)).text_color(rgb(colors.quiet))),
                )
                .on_click(cx.listener(move |s, _, _, cx| s.open(TabKind::Subagent(id.clone()), cx))),
        )
    }

    /// A subagent's own transcript, in its tab: what it was asked, then what it
    /// said and did.
    pub(super) fn subagent_view(&self, id: &str, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let colors = palette(cx);
        let found = self.current_thread().and_then(|t| crate::model::find_subagent(&t.blocks, id).map(|tool| (t, tool)));
        let Some((thread, tool)) = found else {
            return empty(colors, Glyph::Subagent, "Subagent not found", "It belongs to another thread, or that thread is gone.").into_any_element();
        };
        let Some(sub) = tool.subagent.as_ref() else { unreachable!() };
        let scope = subagent_scope(thread.id, id);
        let running = tool.working();
        let available = self.subagent_scroll.bounds().size.width;
        let on_link = self.link_opener(cx);
        let mut list = col().px_5().pt_4().pb_5().gap(px(6.)).map(|s| {
            if available > px(0.) { s.w(available.min(px(COLUMN))) } else { s.w_full().max_w(px(COLUMN)) }
        });
        let status = match tool.status {
            _ if running => "Working",
            Status::Failed => "Failed",
            _ => "Done",
        };
        list = list.child(
            row()
                .gap_2()
                .pb_1()
                .child(subagent_mark(colors, if running { Status::Running } else { tool.status }))
                .child(div().flex_1().min_w_0().text_size(px(crate::theme::scaled_ui(15.))).font_weight(FontWeight::MEDIUM).child(subagent_title(tool)))
                .child(meta(colors, match &sub.kind {
                    Some(kind) => format!("{kind} · {status}"),
                    None => status.to_string(),
                })),
        );
        if let Some(prompt) = sub.prompt.as_deref().filter(|p| !p.trim().is_empty()) {
            list = list.child(
                div()
                    .mb_2()
                    .px_3()
                    .py_2()
                    .rounded(px(8.))
                    .bg(rgb(colors.panel))
                    .border_1()
                    .border_color(rgb(colors.row_border))
                    .text_color(rgb(colors.muted))
                    .child(md::render(
                        SharedString::from(format!("subagent-prompt-{scope}")),
                        prompt.trim(),
                        md::Breaks::Hard,
                        colors,
                        mono(),
                        px(crate::theme::mono_size()),
                        None,
                        Some(on_link.clone()),
                    )),
            );
        }
        list = list.children(self.block_rows(window, colors, scope, &sub.blocks, running, false, cx));
        if running {
            list = list.child(
                row()
                    .h(px(28.))
                    .gap_2()
                    .text_size(px(crate::theme::scaled_ui(12.5)))
                    .text_color(rgb(colors.muted))
                    .child(spinner(colors))
                    .child("Working…"),
            );
        } else if sub.blocks.is_empty() {
            list = list.child(meta(colors, "It left nothing to show.".to_string()));
        }
        // What it handed back to the agent that started it.
        let result = tool.output.trim();
        if !running && !result.is_empty() {
            list = list
                .child(row().pt_3().child(meta(colors, "Returned".to_string())))
                .child(div().py(px(5.)).child(md::render(
                    SharedString::from(format!("subagent-result-{scope}")),
                    result,
                    md::Breaks::Hard,
                    colors,
                    mono(),
                    px(crate::theme::mono_size()),
                    None,
                    Some(on_link),
                )));
        }
        div()
            .relative()
            .size_full()
            .child(
                div()
                    .id(SharedString::from(format!("subagent-{scope}")))
                    .size_full()
                    .overflow_y_scroll()
                    .track_scroll(&self.subagent_scroll)
                    .child(list.mx_auto()),
            )
            .vertical_scrollbar(&self.subagent_scroll)
            .into_any_element()
    }

    /// An agent that isn't signed in: what is wrong, and the command that fixes
    /// it in a code block, so it can be copied.
    fn sign_in_block(&self, colors: Palette, thread: usize, index: usize, agent: &str, command: Option<&str>) -> Div {
        let steps = match command {
            Some(_) => "Run this in a terminal (⌃ `), finish signing in in your browser, then send your message again.",
            None => "Sign in with its own command-line tool, then send your message again.",
        };
        row()
            .items_start()
            .py(px(4.))
            .gap_2()
            .text_size(px(crate::theme::scaled_ui(12.5)))
            .text_color(rgb(colors.muted))
            .child(row().h(px(19.)).child(icon(IconName::Info).size(px(13.)).text_color(rgb(colors.quiet))))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(6.))
                    .child(div().line_height(relative(1.5)).child(format!("{agent} isn't signed in. {steps}")))
                    .children(command.map(|command| {
                        md::render(
                            SharedString::from(format!("sign-in-{thread}-{index}")),
                            &format!("```sh\n{command}\n```"),
                            md::Breaks::Hard,
                            colors,
                            mono(),
                            px(crate::theme::mono_size()),
                            Some((self.selection.clone(), index)),
                            None,
                        )
                    })),
            )
    }

    /// A run of thinking and tool calls folded into one line; clicking it
    /// shows them in place.
    fn summary_line(&self, colors: Palette, thread: usize, start: usize, line: String, cx: &mut Context<Self>) -> Div {
        let key = (thread, start);
        let open = self.open_summaries.contains(&key);
        div().child(
            row()
                .id(SharedString::from(format!("summary-{thread}-{start}")))
                .h(px(26.))
                .gap(px(4.))
                .text_size(px(crate::theme::scaled_ui(13.)))
                .text_color(rgb(colors.muted))
                .cursor_pointer()
                .hover(|s| s.text_color(rgb(colors.text)))
                .child(div().whitespace_nowrap().child(line))
                .child(icon(if open { IconName::ChevronDown } else { IconName::ChevronRight }).size(px(12.)).flex_shrink_0())
                .on_click(cx.listener(move |s, _, _, cx| {
                    if !s.open_summaries.remove(&key) {
                        s.open_summaries.insert(key);
                    }
                    cx.notify();
                })),
        )
    }

    /// The agent asking before it acts: the question and one button per answer.
    fn permission_block(&self, colors: Palette, permission: &Permission, cx: &mut Context<Self>) -> Div {
        let id = permission.id;
        let mut actions = row().gap_2();
        for (i, Answer { id: answer, name, allow }) in permission.answers.iter().enumerate() {
            let (answer, name, allow) = (answer.clone(), name.clone(), *allow);
            actions = actions.child(
                row()
                    .id(SharedString::from(format!("answer-{id}-{i}")))
                    .h(px(26.))
                    .px(px(10.))
                    .rounded(px(5.))
                    .text_size(px(crate::theme::scaled_ui(12.5)))
                    .cursor_pointer()
                    .map(|s| {
                        // The first way to say yes is the one to reach for.
                        if allow && i == 0 {
                            s.bg(rgb(colors.blue))
                                .text_color(rgb(colors.primary_text))
                                .font_weight(FontWeight::MEDIUM)
                                .hover(|s| s.opacity(0.9))
                        } else {
                            s.border_1().border_color(rgb(colors.border)).hover(|s| s.bg(rgb(colors.hover)))
                        }
                    })
                    .child(name.clone())
                    .on_click(cx.listener(move |s, _, _, cx| s.answer(id, Some((answer.clone(), name.clone())), cx))),
            );
        }
        let waiting = permission.chosen.is_none();
        card(colors)
            .my_1()
            .when(waiting, |s| s.border_color(rgb(colors.blue)))
            .child(
                row()
                    .min_h(px(40.))
                    .pl_3()
                    .pr_2()
                    .py(px(6.))
                    .gap_2()
                    .child(icon(Glyph::ShieldCheck).text_color(rgb(if waiting { colors.blue } else { colors.quiet })))
                    .child(div().flex_1().min_w_0().truncate().when(!waiting, |s| s.text_color(rgb(colors.muted))).child(permission.title.clone()))
                    .map(|s| match &permission.chosen {
                        None => s.child(actions),
                        Some(chosen) => s.child(label(colors, chosen.clone()).pr_1()),
                    }),
            )
    }

    /// The agent's questions: one-of and many-of choices, yes or no, and
    /// typed answers, sent together. Once settled, the answers given.
    fn ask_block(&self, window: &Window, colors: Palette, thread: usize, ask: &Ask, cx: &mut Context<Self>) -> Div {
        let id = ask.id;
        // Only the first waiting card takes keys; the cursor shows while it has them.
        let keyed = self.waiting_ask().is_some_and(|(t, a)| t == thread && a.id == id);
        let cursor = self
            .ask_position()
            .filter(|_| keyed && self.ask_focus.is_focused(window))
            .map(|(_, _, q, c)| (q, c));
        let small = px(crate::theme::scaled_ui(12.5));
        let header = row()
            .items_start()
            .gap_2()
            .child(row().h(px(20.)).child(icon(Glyph::Message).text_color(rgb(if ask.outcome.is_none() { colors.blue } else { colors.quiet }))))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .line_height(relative(1.5))
                    .when(ask.outcome.is_some(), |s| s.text_color(rgb(colors.muted)))
                    .child(ask.message.clone()),
            );
        let mut body = col().px_3().py(px(8.)).gap(px(10.)).child(header);
        match &ask.outcome {
            Some(AskOutcome::Answered(answers)) if !answers.is_empty() => {
                let mut list = col().pl(px(22.)).gap(px(2.)).text_size(small);
                for (name, answer) in answers {
                    list = list.child(
                        div()
                            .line_height(relative(1.5))
                            .child(span_pair(colors, name, answer)),
                    );
                }
                return card(colors).my_1().child(body.child(list));
            }
            Some(outcome) => {
                let said = match outcome {
                    AskOutcome::Answered(_) => "Sent with no answers",
                    AskOutcome::Skipped => "Skipped",
                    AskOutcome::Dismissed => "Dismissed",
                };
                return card(colors).my_1().child(body.child(label(colors, said).pl(px(22.))));
            }
            None => {}
        }
        let several = ask.questions.len() > 1;
        for (qi, q) in ask.questions.iter().enumerate() {
            let field = q.field.clone();
            let picked = ask.picks.get(&q.field).cloned().unwrap_or_default();
            let mut section = col().pl(px(22.)).gap(px(4.));
            let mut heading = row().gap_1().text_size(px(crate::theme::scaled_ui(12.))).text_color(rgb(colors.muted));
            if let Some(title) = &q.title {
                heading = heading.child(div().font_weight(FontWeight::MEDIUM).child(title.clone()));
            }
            if q.required {
                heading = heading.child(div().text_color(rgb(colors.quiet)).child("required"));
            }
            section = section.child(heading);
            let choice_kind = matches!(q.kind, QuestionKind::Single(_) | QuestionKind::Multi(_) | QuestionKind::Yes);
            if let Some(prompt) = &q.prompt
                && choice_kind
                && (several || q.title.is_none())
            {
                section = section.child(div().line_height(relative(1.5)).child(prompt.clone()));
            }
            match &q.kind {
                QuestionKind::Single(choices) | QuestionKind::Multi(choices) => {
                    let multi = matches!(q.kind, QuestionKind::Multi(_));
                    for (n, choice) in choices.iter().enumerate() {
                        let on = picked.contains(&choice.value);
                        let here = cursor == Some((qi, n));
                        let (field, value) = (field.clone(), choice.value.clone());
                        section = section.child(
                            row()
                                .id(SharedString::from(format!("ask-{thread}-{id}-{}-{n}", q.field)))
                                .items_start()
                                .gap_2()
                                .px_2()
                                .py(px(5.))
                                .rounded(px(5.))
                                .border_1()
                                .border_color(rgb(if on { colors.blue } else { colors.border }))
                                .when(here, |s| s.bg(rgb(colors.hover)))
                                .cursor_pointer()
                                .hover(|s| s.bg(rgb(colors.hover)))
                                .child(row().h(px(19.)).child(mark(colors, multi, on)))
                                .child(
                                    col()
                                        .flex_1()
                                        .min_w_0()
                                        .line_height(relative(1.5))
                                        .child(choice.label.clone())
                                        .when_some(choice.description.clone(), |s, d| {
                                            s.child(div().text_size(small).text_color(rgb(colors.muted)).child(d))
                                        }),
                                )
                                .on_click(cx.listener(move |s, _, window, cx| {
                                    s.ask_cursor = Some((thread, id, qi, n));
                                    s.ask_focus.focus(window);
                                    s.pick(id, field.clone(), value.clone(), cx)
                                })),
                        );
                    }
                }
                QuestionKind::Yes => {
                    let mut buttons = row().gap_2();
                    for (n, (value, name)) in [("true", "Yes"), ("false", "No")].into_iter().enumerate() {
                        let on = picked.iter().any(|p| p == value);
                        let here = cursor == Some((qi, n));
                        let field = field.clone();
                        buttons = buttons.child(
                            row()
                                .id(SharedString::from(format!("ask-{thread}-{id}-{}-{value}", q.field)))
                                .h(px(26.))
                                .px(px(10.))
                                .gap_1()
                                .rounded(px(5.))
                                .border_1()
                                .border_color(rgb(if on { colors.blue } else { colors.border }))
                                .text_size(small)
                                .when(here, |s| s.bg(rgb(colors.hover)))
                                .cursor_pointer()
                                .hover(|s| s.bg(rgb(colors.hover)))
                                .child(mark(colors, false, on))
                                .child(name)
                                .on_click(cx.listener(move |s, _, window, cx| {
                                    s.ask_cursor = Some((thread, id, qi, n));
                                    s.ask_focus.focus(window);
                                    s.pick(id, field.clone(), value.into(), cx)
                                })),
                        );
                    }
                    section = section.child(buttons);
                }
                QuestionKind::Text | QuestionKind::Number { .. } => {
                    if let Some(input) = self.ask_inputs.get(&(thread, id, q.field.clone())) {
                        section = section.child(
                            div()
                                .px_2()
                                .py(px(3.))
                                .rounded(px(5.))
                                .border_1()
                                .border_color(rgb(colors.border))
                                .child(Input::new(input).appearance(false).p_0()),
                        );
                    }
                }
            }
            body = body.child(section);
        }
        if let Some(error) = self.ask_errors.get(&(thread, id)) {
            body = body.child(div().pl(px(22.)).text_size(small).text_color(rgb(colors.red)).child(error.clone()));
        }
        let button = |name: &'static str, primary: bool| {
            row()
                .id(SharedString::from(format!("ask-{thread}-{id}-{name}")))
                .h(px(26.))
                .px(px(10.))
                .rounded(px(5.))
                .text_size(small)
                .cursor_pointer()
                .map(|s| {
                    if primary {
                        s.bg(rgb(colors.blue)).text_color(rgb(colors.primary_text)).font_weight(FontWeight::MEDIUM).hover(|s| s.opacity(0.9))
                    } else {
                        s.border_1().border_color(rgb(colors.border)).hover(|s| s.bg(rgb(colors.hover)))
                    }
                })
                .child(name)
        };
        body = body.child(
            row()
                .pl(px(22.))
                .gap_2()
                .child(button("Submit", true).on_click(cx.listener(move |s, _, _, cx| s.reply(id, false, cx))))
                .child(button("Skip", false).on_click(cx.listener(move |s, _, _, cx| s.reply(id, true, cx))))
                .when(keyed, |s| {
                    s.child(div().flex_1()).child(label(colors, "↑↓ choose · Space pick · Tab next · ⌘↩ send · Esc skip").text_color(rgb(colors.quiet)))
                }),
        );
        card(colors)
            .my_1()
            .border_color(rgb(colors.blue))
            .when(keyed, |s| s.key_context("Ask").track_focus(&self.ask_focus))
            .child(body)
    }

    /// What a finished turn left behind, with the way into reviewing it.
    fn changes_card(&self, colors: Palette, files: usize, adds: usize, dels: usize, cx: &mut Context<Self>) -> Div {
        card(colors).mt_2().child(
            row()
                .h(px(40.))
                .pl_3()
                .pr_2()
                .gap_2()
                .child(icon(Glyph::FileDiff).text_color(rgb(colors.amber)))
                .child(div().font_weight(FontWeight::MEDIUM).child(format!("{files} file{} changed", if files == 1 { "" } else { "s" })))
                .child(stat(colors, adds as u32, dels as u32))
                .child(div().flex_1())
                .child(
                    row()
                        .id("review-changes")
                        .h(px(26.))
                        .px(px(10.))
                        .rounded(px(5.))
                        .border_1()
                        .border_color(rgb(colors.border))
                        .text_size(px(crate::theme::scaled_ui(12.5)))
                        .cursor_pointer()
                        .hover(|s| s.bg(rgb(colors.hover)))
                        .child("Review changes")
                        .on_click(cx.listener(|s, _, _, cx| {
                            s.side = Side::Changes;
                            s.side_open = true;
                            cx.notify();
                        })),
                ),
        )
    }

    fn composer_view(&self, colors: Palette, thread: &Thread, window: &Window, cx: &mut Context<Self>) -> Div {
        let empty = self.composer.read(cx).value().trim().is_empty();
        let busy = thread.state.busy();
        let has_model = thread.settings.iter().any(|s| s.role == Role::Model);
        let has_effort = thread.settings.iter().any(|s| s.role == Role::Effort);
        // The composer sits low in the window, so its menus open upward.
        let agent = self.popover_trigger(
            "agent",
            segment(colors, option_face(colors, "agent-button", self.agent_glyph(thread.agent), self.agent_name(thread).to_string(), "Agent", self.popover_open("agent")), true, !has_model && !has_effort),
            Corner::BottomRight,
            260.,
            None,
            |s, weak, _| {
                // Switching a started thread hands it off with a digest of the
                // conversation; not mid-turn, while the old agent still works.
                let started = s.current_thread().is_some_and(|t| !t.blocks.is_empty());
                let busy = s.current_thread().is_some_and(|t| t.is_active());
                let current = s.current_thread().map(|t| t.agent);
                let label = match (started, busy) {
                    (true, true) => "Agent · hand off once this turn ends",
                    (true, false) => "Hand off to",
                    _ => "Agent",
                };
                let mut entries = vec![Entry::Label(label.into())];
                for (i, spec) in s.settings.agents.iter().enumerate() {
                    let weak = weak.clone();
                    entries.push(Entry::Item(
                        Item::new(spec.name.clone())
                            .icon(super::chrome::agent_glyph(Some(spec)))
                            .checked(current == Some(i))
                            .disabled(busy && current != Some(i))
                            .on_click(move |_, cx| {
                                let _ = weak.update(cx, |s, cx| s.set_agent(i, cx));
                            }),
                    ));
                }
                entries
            },
            cx,
        );
        // Whatever the agent lets a session change shows up here, and applies mid-thread.
        let mode = thread.settings.iter().find(|s| s.role == Role::Mode).map(|setting| {
            self.popover_trigger(
                "mode",
                segment(colors, option_face(colors, "mode-button", Glyph::ShieldCheck, setting.current_name().to_string(), "How much the agent may do before asking", self.popover_open("mode")), true, true),
                Corner::BottomLeft,
                300.,
                None,
                move |s, weak, _| s.setting(Role::Mode).map(|setting| choices(setting, weak, true)).unwrap_or_default(),
                cx,
            )
        });
        // Agent, model and effort share one pill, split by hairlines.
        let model = thread.settings.iter().find(|s| s.role == Role::Model).map(|setting| {
            self.popover_trigger(
                "model",
                segment(colors, option_face(colors, "model-button", Glyph::Sparkle, setting.current_name().to_string(), "Model", self.popover_open("model")), false, !has_effort),
                Corner::BottomRight,
                300.,
                None,
                move |s, weak, _| s.setting(Role::Model).map(|setting| choices(setting, weak, false)).unwrap_or_default(),
                cx,
            )
        });
        // Effort is a scale, so it gets a slider rather than a list.
        let effort = thread.settings.iter().find(|s| s.role == Role::Effort).map(|setting| {
            self.anchor(
                "effort",
                segment(colors, option_face(colors, "effort-button", Glyph::Gauge, setting.current_name().to_string(), "Reasoning effort", self.effort_open), false, true)
                    .when(self.effort_open, |s| s.bg(rgb(colors.popover_hover)).text_color(rgb(colors.text)))
                    .on_click(cx.listener(|s, _, _, cx| {
                        if s.dismissed.take().is_some_and(|(a, at)| a == "effort" && at.elapsed() < Duration::from_millis(400)) {
                            return;
                        }
                        s.effort_open = !s.effort_open;
                        cx.notify();
                    })),
            )
        });
        let follow_up = self.settings.follow_up_mode;
        let supports_steering = thread.supports_steering;
        let stop = busy.then(|| {
            row()
                .id("stop")
                .size(px(26.))
                .ml_1()
                .flex_shrink_0()
                .justify_center()
                .rounded_full()
                .bg(rgb(colors.text))
                .text_color(rgb(colors.background))
                .cursor_pointer()
                .child(icon(Glyph::Stop).size(px(12.)))
                .tooltip(|w, cx| Tooltip::new("Stop · esc").build(w, cx))
                .on_click(cx.listener(|s, _, _, cx| s.stop(cx)))
        });
        // An interrupted thread with nothing typed offers to carry on instead.
        let resume = empty && thread.interrupted();
        let send = row()
            .id("send")
            .size(px(26.))
            .ml_1()
            .flex_shrink_0()
            .justify_center()
            .rounded_full()
            .map(|s| {
                if empty && !resume {
                    s.bg(rgb(colors.hover)).text_color(rgb(colors.quiet))
                } else {
                    s.bg(rgb(colors.blue)).text_color(rgb(colors.primary_text)).cursor_pointer()
                }
            })
            .map(|s| if resume { s.child(icon(Glyph::Play).size(px(12.))) } else { s.child(icon(IconName::ArrowUp)) })
            .tooltip(move |w, cx| {
                let tip = if resume {
                    "Continue · ↵"
                } else if !busy {
                    "Send · ↵"
                } else if follow_up == FollowUpMode::Queue || !supports_steering {
                    "Queue message · ↵"
                } else {
                    "Steer agent · ↵"
                };
                Tooltip::new(tip).build(w, cx)
            })
            .on_click(cx.listener(|s, _, w, cx| s.submit(&Submit, w, cx)));
        // Docked across the bottom of the chat, edge to edge, under a single rule.
        let composer = col()
            .w_full()
            .min_h(px(112.))
            .border_t_1()
            .border_color(rgb(colors.border))
            .bg(rgb(colors.panel))
            .debug_selector(|| "composer".into())
            // Files dragged anywhere over the chat land here; it lights up to say so.
            .group_drag_over::<ExternalPaths>(CHAT_DROP, move |s| s.bg(rgb(colors.blue_tint)).border_color(rgb(colors.blue)))
            // Ahead of the input's own paste, which only knows text.
            .capture_action(cx.listener(|s, _: &gpui_component::input::Paste, window, cx| {
                if s.paste_image(window, cx) {
                    cx.stop_propagation();
                }
            }))
            .child(
                div().key_context("Composer").flex_1().px(px(14.)).pt(px(12.)).pb(px(6.)).child(
                    self.composer.clone(),
                ),
            )
            .child(
                row()
                    .h(px(36.))
                    .px(px(8.))
                    .gap(px(2.))
                    .children(mode.map(|m| div().rounded_full().bg(rgb(colors.hover)).child(m)))
                    .when(thread.session.is_some() && !thread.ready, |s| {
                        s.child(row().px(px(7.)).gap(px(6.)).text_size(px(crate::theme::scaled_ui(12.))).text_color(rgb(colors.quiet)).child(spinner(colors)).child("Connecting…"))
                    })
                    .child(div().flex_1())
                    .child({
                        let line = || div().w(px(1.)).h(px(12.)).flex_shrink_0().bg(rgb(colors.border));
                        row()
                            .rounded_full()
                            .bg(rgb(colors.hover))
                            .child(agent)
                            .when(has_model, |s| s.child(line()))
                            .children(model)
                            .when(has_effort, |s| s.child(line()))
                            .children(effort)
                    })
                    .children(stop)
                    .child(send),
            );
        let composer = self.with_command_menu(composer, colors, window, cx);
        self.with_mention_menu(composer, colors, window, cx)
    }

    /// Clicking a link in the transcript: web links go to the browser, paths to
    /// the project's files (agents link them as `src/x.rs`, `src/x.rs:12` or
    /// `file:///…`, or just write them), opened in a tab beside the chat.
    /// ⌘-click shows the path in Finder instead.
    fn link_opener(&self, cx: &mut Context<Self>) -> md::OnLink {
        let root = self.current_project().path.clone();
        let this = cx.entity().downgrade();
        std::rc::Rc::new(move |url: &str, window: &mut Window, cx: &mut App| {
            if md::is_web(url) {
                return cx.open_url(url);
            }
            match link_path(url, root.as_deref()) {
                Some((path, _)) if window.modifiers().platform && path.exists() => cx.reveal_path(&path),
                Some((path, lines)) if path.is_file() => {
                    this.update(cx, |s, cx| s.open_at(path, lines, cx)).ok();
                }
                Some((path, _)) if path.exists() => cx.reveal_path(&path),
                // Some other app's scheme, such as `vscode://` or `zed://`.
                _ if url.contains("://") => cx.open_url(url),
                _ => {}
            }
        })
    }

    /// A transcript's blocks, one row each, with runs of activity folded as
    /// the settings say. `scope` keys what's open or picked in them: a thread's
    /// id, or a subagent's. `live` keeps the last run open while work goes on;
    /// `selectable` ties the text into the transcript's selection.
    fn block_rows(&self, window: &Window, colors: Palette, scope: usize, blocks: &[Block], live: bool, selectable: bool, cx: &mut Context<Self>) -> Vec<Div> {
        let on_link = self.link_opener(cx);
        let mut rows: Vec<Div> = Vec::new();
        let now = chrono::Local::now();
        let mode = self.settings.activity;
        // Runs of thinking and tool calls fold away once something follows
        // them; the run the agent is still in stays live.
        let mut folds: HashMap<usize, usize> = HashMap::new();
        if mode != ActivityMode::Visible {
            for run in activity_runs(blocks) {
                if run.end < blocks.len() || !live || mode == ActivityMode::Hidden {
                    folds.insert(run.start, run.end);
                }
            }
        }
        let mut skip_until = 0;
        for (i, block) in blocks.iter().enumerate() {
            if i < skip_until {
                continue;
            }
            if let Some(&end) = folds.get(&i) {
                if mode == ActivityMode::Hidden {
                    skip_until = end;
                    continue;
                }
                let line = activity_summary(&blocks[i..end]);
                rows.push(self.summary_line(colors, scope, i, line, cx));
                if !self.open_summaries.contains(&(scope, i)) {
                    skip_until = end;
                    continue;
                }
            }
            rows.push(match block {
                Block::User(message) => self.user_block(colors, scope, i, message, now, &on_link),
                Block::TurnEnded { at, worked_ms } => {
                    row().h(px(22.)).child(meta(colors, format!("Worked for {} · {}", duration(*worked_ms), clock(*at, now))))
                }
                Block::Text(text) => div().py(px(5.)).child(md::render(
                    SharedString::from(format!("md-{}-{i}", scope)),
                    text.trim(),
                    md::Breaks::Hard,
                    colors,
                    mono(),
                    px(crate::theme::mono_size()),
                    selectable.then(|| (self.selection.clone(), i)),
                    Some(on_link.clone()),
                )),
                Block::Thought(text) => self.thought_block(colors, scope, i, text, cx),
                Block::Tool(tool) => self.tool_block(window, colors, scope, i, tool, cx),
                Block::Permission(permission) => self.permission_block(colors, permission, cx),
                Block::Ask(ask) => self.ask_block(window, colors, scope, ask, cx),
                Block::Notice(text) => row()
                    .items_start()
                    .py(px(4.))
                    .gap_2()
                    .text_size(px(crate::theme::scaled_ui(12.5)))
                    .text_color(rgb(colors.muted))
                    .child(row().h(px(19.)).child(icon(IconName::Info).size(px(13.)).text_color(rgb(colors.quiet))))
                    .child(div().flex_1().min_w_0().line_height(relative(1.5)).child(text.clone())),
                Block::SignIn { agent, command } => self.sign_in_block(colors, scope, i, agent, command.as_deref()),
                Block::Handoff { from, to, at, .. } => row()
                    .py(px(6.))
                    .gap_2()
                    .child(div().flex_1().h(px(1.)).bg(rgb(colors.border)))
                    .child(meta(colors, format!("Handed off from {from} to {to} · {}", clock(*at, now))))
                    .child(div().flex_1().h(px(1.)).bg(rgb(colors.border))),
            });
        }
        rows
    }

    pub(super) fn chat_view(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let colors = palette(cx);
        let Some(thread) = self.current_thread() else {
            return empty(colors, Glyph::Message, "No thread selected", "Pick a thread on the left, or start a new one with ⌘ N.").into_any_element();
        };
        // The column gets its width in pixels, from the last frame's bounds. With a
        // percentage width GPUI sized the column before its text had wrapped, so the
        // scroll range stopped short of the last lines.
        let available = self.transcript.bounds().size.width;
        // Where the selection was last painted, for its "Add to chat" button,
        // before text records where it lands this time.
        // A comment being written shows by its quote, in place of the button.
        let comment = self.comment.as_ref().filter(|c| c.in_transcript());
        let selection_ends = {
            let selection = self.selection.borrow();
            match comment.and_then(|c| c.span()) {
                Some(span) => Some(selection.ends_of(span)),
                None => (!selection.is_empty() && !selection.dragging).then(|| selection.ends()),
            }
        };
        // Built before the segments are forgotten: it counts matches in them.
        let find_bar = self.thread_find_open.then(|| self.thread_find_bar(colors, cx));
        // A picked search result is found among them too.
        self.resolve_reveal(window, colors);
        self.selection.borrow_mut().forget_layout();
        self.mark_quotes(thread.id, colors, cx);
        let mut list = col().px_5().pt_3().pb_5().gap(px(6.)).map(|s| {
            if available > px(0.) { s.w(available.min(px(COLUMN))) } else { s.w_full().max_w(px(COLUMN)) }
        });
        list = list.children(self.block_rows(window, colors, thread.id, &thread.blocks, thread.is_active(), true, cx));
        for (n, queued) in thread.queued.iter().enumerate() {
            list = list.child(self.queued_block(colors, n, &queued.shown));
        }
        if thread.state == ThreadState::Running {
            list = list.child(
                row()
                    .h(px(28.))
                    .gap_2()
                    .text_size(px(crate::theme::scaled_ui(12.5)))
                    .text_color(rgb(colors.muted))
                    .child(spinner(colors))
                    .child(if thread.ready { "Working…" } else { "Starting the agent…" })
                    .child(div().text_color(rgb(colors.quiet)).child("esc to interrupt")),
            );
        }
        if let Some(problem) = &thread.problem {
            list = list.child(
                row()
                    .items_start()
                    .py(px(4.))
                    .gap_2()
                    .text_size(px(crate::theme::scaled_ui(12.5)))
                    .child(row().h(px(19.)).child(icon(IconName::TriangleAlert).size(px(13.)).text_color(rgb(colors.red))))
                    .child(div().flex_1().min_w_0().line_height(relative(1.5)).child(problem.clone())),
            );
        }
        if thread.state == ThreadState::Done {
            let changes = thread.changes();
            if !changes.is_empty() {
                let (adds, dels) = changes.iter().fold((0, 0), |(a, d), c| (a + c.adds, d + c.dels));
                list = list.child(self.changes_card(colors, changes.len(), adds, dels, cx));
            }
        }
        let transcript = if thread.blocks.is_empty() && thread.problem.is_none() {
            col()
                .flex_1()
                .size_full()
                .items_center()
                .justify_center()
                .p_6()
                .child(super::retro_mac::RetroMac::new(colors, self.composer.read(cx).value().replace(super::composer::doc::OBJ, "")))
                .into_any_element()
        } else {
            let transcript = div()
                .id("transcript")
                .size_full()
                .overflow_y_scroll()
                .track_scroll(&self.transcript)
                // A sideways swipe belongs to the code block under it. Unrestricted,
                // gpui turns a purely sideways delta into an up-and-down one here,
                // and the transcript jumps away from the block being scrolled.
                .map(|mut d| {
                    d.style().restrict_scroll_to_axis = Some(true);
                    d
                })
                // Any scroll up lets go of the end; reaching it again takes hold.
                .on_scroll_wheel(cx.listener(|s, e: &ScrollWheelEvent, _, _| {
                    let dy = e.delta.pixel_delta(px(16.)).y;
                    if dy > px(0.) {
                        s.follow = false;
                    } else if dy < px(0.) {
                        let end = -s.transcript.max_offset().height;
                        s.follow = s.transcript.offset().y + dy <= end + px(2.);
                    }
                }))
                // Dragging over text selects it; ⌘ C copies it.
                .on_mouse_down(MouseButton::Left, cx.listener(|s, e: &MouseDownEvent, window, cx| {
                    s.line_selection = None;
                    if s.selection.borrow_mut().press(e.position, e.click_count, e.modifiers.shift) {
                        // Away from the composer, so ⌘ C reaches the transcript.
                        s.focus.focus(window);
                    }
                    cx.notify();
                }))
                .on_mouse_move(cx.listener(|s, e: &MouseMoveEvent, _, cx| {
                    if e.pressed_button == Some(MouseButton::Left) && s.selection.borrow_mut().drag(e.position) {
                        cx.notify();
                    }
                }))
                .on_mouse_up(MouseButton::Left, cx.listener(|s, _, _, cx| {
                    s.selection.borrow_mut().dragging = false;
                    cx.notify();
                }))
                .on_mouse_up_out(MouseButton::Left, cx.listener(|s, _, _, cx| {
                    s.selection.borrow_mut().dragging = false;
                    cx.notify();
                }))
                .child(list.mx_auto());
            // The scrollbar moves the view without wheel events: a drag that ends
            // off the end lets go of it, and one that ends at the end takes hold.
            // A click that doesn't move the view leaves `follow` as it was.
            let release = |s: &mut Self, cx: &mut Context<Self>| {
                let Some(pressed) = s.holding_transcript.take() else { return };
                let now = s.transcript.offset().y;
                if now != pressed {
                    s.follow = now <= -s.transcript.max_offset().height + px(2.);
                }
                if s.follow {
                    s.transcript.scroll_to_bottom();
                }
                cx.notify();
            };
            div()
                .relative()
                .size_full()
                .capture_any_mouse_down(cx.listener(|s, _, _, _| s.holding_transcript = Some(s.transcript.offset().y)))
                .capture_any_mouse_up(cx.listener(move |s, _, _, cx| release(s, cx)))
                .on_mouse_up_out(MouseButton::Left, cx.listener(move |s, _, _, cx| release(s, cx)))
                .child(transcript)
                .vertical_scrollbar(&self.transcript)
                .into_any_element()
        };
        col()
            .group(CHAT_DROP)
            .size_full()
            .debug_selector(|| "chat".into())
            // Files dropped anywhere on the chat, transcript or composer, go into the message.
            .on_drop(cx.listener(|s, paths: &ExternalPaths, window, cx| {
                s.insert_dropped_paths(paths.paths(), window, cx);
            }))
            .child(div().relative().flex_1().min_h_0().child(transcript).children(find_bar).when_some(selection_ends, |s, (start, end)| {
                // Below the selection's last line; above its first when the end is
                // scrolled away; in the transcript's corner when both are.
                let view = self.transcript.bounds();
                let visible = |p: &Point<Pixels>| p.y >= view.top() && p.y <= view.bottom();
                let (corner, at) = match (end.filter(visible), start.filter(visible)) {
                    (Some(end), _) => (Corner::TopLeft, point(end.x, end.y + px(6.))),
                    (None, Some(start)) => (Corner::BottomLeft, point(start.x, start.y - px(6.))),
                    (None, None) => (Corner::BottomRight, view.bottom_right() - point(px(16.), px(12.))),
                };
                s.child(
                    deferred(
                        anchored()
                            .anchor(corner)
                            .position(at)
                            .snap_to_window_with_margin(px(8.))
                            .child(match comment {
                                Some(pending) => self.comment_box(pending, cx).into_any_element(),
                                None => self.add_to_chat_button("add-selection", cx).into_any_element(),
                            }),
                    )
                    .with_priority(1),
                )
            }))
            .child(div().flex_shrink_0().w_full().child(self.composer_view(colors, thread, window, cx)))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn tool_output_images_are_drawn_not_listed() {
        let dir = std::env::temp_dir().join(format!("chat-tool-images-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("a b")).unwrap();
        let (one, two) = (dir.join("a b/one.jpg"), dir.join("two.png"));
        std::fs::write(&one, b"x").unwrap();
        std::fs::write(&two, b"x").unwrap();
        let output = format!(
            "Read /tmp/b.jpg\n\n\n![image](<{}>)\n\n![shot]({})\n![gone](/nowhere/x.png)",
            one.display(),
            two.display()
        );
        let (text, pictures) = super::output_images(&output);
        assert_eq!(pictures, [one, two]);
        assert_eq!(text, "Read /tmp/b.jpg\n\n![gone](/nowhere/x.png)", "one that isn't there stays as text");
        assert_eq!(super::output_images("plain").0, "plain");
        let _ = std::fs::remove_dir_all(dir);
    }

    use super::{Mentions, activity_runs, activity_summary, replace_file_mentions, thought_lines};
    use crate::{agent::{Kind, Status}, model::{Block, ToolCall}};

    fn tool(kind: Kind, status: Status, file: Option<&str>) -> Block {
        Block::Tool(ToolCall {
            id: String::new(),
            title: "t".into(),
            kind,
            status,
            diffs: vec![],
            output: String::new(),
            locations: file.map(|f| vec![f.into()]).unwrap_or_default(),
            subagent: None,
        })
    }

    #[test]
    fn activity_runs_split_at_prose() {
        let blocks = vec![
            Block::Thought("Planning".into()),
            tool(Kind::Read, Status::Done, None),
            Block::Text("Found it".into()),
            tool(Kind::Execute, Status::Done, None),
        ];
        assert_eq!(activity_runs(&blocks), [0..2, 3..4]);
    }

    #[test]
    fn summaries_read_like_a_sentence() {
        let run = vec![
            tool(Kind::Execute, Status::Done, None),
            tool(Kind::Read, Status::Done, Some("/a/b.rs")),
            tool(Kind::Read, Status::Done, Some("/a/c.rs")),
            tool(Kind::Execute, Status::Failed, None),
        ];
        assert_eq!(activity_summary(&run), "Ran 2 commands, read 2 files, 1 failed");
        assert_eq!(activity_summary(&run[1..2]), "Read b.rs");
        assert_eq!(activity_summary(&[Block::Thought("x".into())]), "Thought");
    }
    use super::super::composer::Draft;
    use super::super::mentions::path_mention as file_mention;
    use std::path::Path;

    #[test]
    fn file_links_resolve_against_the_project() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let md = root.join("src/workspace/md.rs");
        for (url, lines) in [
            ("src/workspace/md.rs", None),
            ("src/workspace/md.rs:12", Some((12, 12))),
            ("src/workspace/md.rs:12:4", Some((12, 12))),
            ("src/workspace/md.rs:12-20", Some((12, 20))),
            ("src/workspace/md.rs#L12", Some((12, 12))),
            ("src/workspace/md.rs#L12-L20", Some((12, 20))),
        ] {
            assert_eq!(super::link_path(url, Some(root)), Some((md.clone(), lines)), "{url}");
        }
        let file_url = format!("file://{}#L3", md.display());
        assert_eq!(super::link_path(&file_url, None), Some((md.clone(), Some((3, 3)))));
        assert_eq!(super::link_path("/tmp/a%20b.txt", None), Some((std::path::PathBuf::from("/tmp/a b.txt"), None)));
        assert_eq!(super::link_path("zed://file", Some(root)), None);
    }
    #[test]
    fn dropped_project_file_shows_only_its_name_and_sends_its_path() {
        let mention = file_mention(Path::new("/project/src/main.rs"), Some(Path::new("/project")));
        assert_eq!(mention.label, "main.rs");
        let mut draft = Draft::plain("see ");
        draft.push_chip(mention);
        assert_eq!(replace_file_mentions(&draft, Mentions::Names), "see main.rs");
        assert_eq!(replace_file_mentions(&draft, Mentions::Paths), "see @src/main.rs");
        let chip = replace_file_mentions(&draft, Mentions::Chips);
        assert!(chip.starts_with("see [main.rs](<chip:") && chip.ends_with("|@src/main.rs>)"));
    }

    #[test]
    fn dropped_screenshot_chip_points_at_its_kept_copy() {
        let shot = Path::new("/var/folders/x/T/TemporaryItems/NSIRD_screencaptureui_x/Screenshot 1.png");
        let copy = Path::new("/config/images/00ab.png");
        let hero = Path::new("/project/public/hero.png");
        let keep = |p: &Path| (p == shot).then(|| copy.to_path_buf());
        let draft = super::dropped_paths(&[shot.to_path_buf(), hero.to_path_buf()], Some(Path::new("/project")), keep);
        let chips = draft.render(|c| format!("[{} {}]", c.label, c.image.as_deref().unwrap_or(Path::new("")).display()));
        // The screenshot's chip keeps its name and shows the copy; other images keep their own path.
        assert_eq!(chips, "[Screenshot 1.png /config/images/00ab.png] [hero.png /project/public/hero.png] ");
        assert_eq!(replace_file_mentions(&draft, Mentions::Paths), "@/config/images/00ab.png @public/hero.png ");
        // A project holding the images folder (the home folder, say) still sends
        // the copy's whole path, which is what attaches it as an image.
        let draft = super::dropped_paths(&[shot.to_path_buf()], Some(Path::new("/config")), keep);
        assert_eq!(replace_file_mentions(&draft, Mentions::Paths), "@/config/images/00ab.png ");
    }

    #[test]
    fn dropped_external_file_sends_its_absolute_path() {
        let mention = file_mention(Path::new("/tmp/example.txt"), Some(Path::new("/project")));
        assert_eq!(replace_file_mentions(&Draft::chip(mention), Mentions::Paths), "@/tmp/example.txt");
    }

    #[test]
    fn durations_read_briefly() {
        assert_eq!(super::duration(42_900), "42s");
        assert_eq!(super::duration(185_000), "3m 05s");
        assert_eq!(super::duration(4_320_000), "1h 12m");
    }

    #[test]
    fn thought_updates_ignore_spacing_lines() {
        let lines = thought_lines("Planning\n\n  Designing  \n\r\nRefining\n");
        assert_eq!(lines, ["Planning", "Designing", "Refining"]);
    }
}

/// How big an image a tool returned is drawn when its call is opened.
const TOOL_IMAGE: (f32, f32) = (180., 120.);

/// A tool's output without the lines that are just an image, `![alt](<path>)`
/// or `![alt](path)` to a file here, and those images' paths in order.
fn output_images(output: &str) -> (String, Vec<std::path::PathBuf>) {
    let mut pictures = Vec::new();
    let mut rest = Vec::new();
    for line in output.lines() {
        match image_line(line.trim()) {
            Some(path) => pictures.push(path),
            None => rest.push(line),
        }
    }
    if pictures.is_empty() {
        return (output.to_string(), pictures);
    }
    // Drop the blank lines left around where the images were.
    let text = rest.join("\n");
    let mut text = text.trim().to_string();
    while text.contains("\n\n\n") {
        text = text.replace("\n\n\n", "\n\n");
    }
    (text, pictures)
}

fn image_line(line: &str) -> Option<std::path::PathBuf> {
    let rest = line.strip_prefix("![")?;
    let (_, target) = rest.split_once("](")?;
    let target = target.strip_suffix(')')?;
    let target = target.strip_prefix('<').and_then(|t| t.strip_suffix('>')).unwrap_or(target);
    let target = target.strip_prefix("file://").unwrap_or(target);
    let path = std::path::PathBuf::from(target);
    (path.is_absolute() && path.is_file()).then_some(path)
}
