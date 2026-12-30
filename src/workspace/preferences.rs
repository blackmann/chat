//! Settings, framed like the main window: sections down the left under a
//! search box, folding to their icons, and the section picked on one lifted
//! sheet, its rows in groups, each a name, a description and a control.
//! Searching lists the matching rows from every section.
use super::ui::*;
use super::*;
use super::layout::{CURVE, RIM, TITLE_PADDING, WINDOW_BUTTONS, fold};
use crate::{
    icons::Glyph,
    menu::{Entry as MenuEntry, Item},
    theme::{DEFAULT_MONO, SYSTEM_UI},
};
use gpui_component::{
    Icon, IconName, Root, Sizable, TitleBar,
    switch::Switch,
    tooltip::Tooltip,
};

/// Monospace families worth offering first, where installed.
const SUGGESTED_MONO: &[&str] = &[
    "SF Mono",
    "Menlo",
    "Monaco",
    "JetBrains Mono",
    "Fira Code",
    "Berkeley Mono",
    "IBM Plex Mono",
    "Cascadia Code",
    "Cascadia Mono",
    "Consolas",
    "Source Code Pro",
    "Geist Mono",
    "Commit Mono",
    "Iosevka",
    "Hack",
];
/// The code font's entry when none is chosen.
const DEFAULT_MONO_LABEL: &str = if cfg!(windows) { "Consolas (default)" } else { "Menlo (default)" };
/// The page's width at most, and the room around it on the sheet.
const PAGE: f32 = 598.;
const MARGIN: f32 = 24.;
/// The space inside a group, and between a row's text and its control.
const INSET: f32 = 12.;
const GAP: f32 = 24.;
/// A menu's button, and one with a size stepper beside it.
const PICKER: f32 = 168.;
const STEPPER: f32 = 70.;
const FONT: f32 = PICKER + 6. + STEPPER;

/// Interface families worth offering first, where installed.
const SUGGESTED_UI: &[&str] = &["SF Pro", "Inter", "Helvetica Neue", "IBM Plex Sans", "Avenir Next", "Geist"];

const SAMPLE: &str = "fn open(&mut self, kind: TabKind) -> usize {\n\t// Focus the tab if it's already open.\n\tself.tabs.iter().position(|t| t.kind == kind).unwrap_or(0)\n}";

/// Tab widths offered; anything 1–8 in the settings file is honoured.
/// Weights offered for the code font; a family without one draws its nearest.
const MONO_WEIGHTS: &[(u16, &str)] = &[
    (100, "Thin"),
    (200, "Extra Light"),
    (300, "Light"),
    (400, "Regular"),
    (500, "Medium"),
    (600, "Semibold"),
    (700, "Bold"),
    (800, "Extra Bold"),
    (900, "Black"),
];

const TAB_WIDTHS: &[(usize, &str)] = &[(2, "2"), (4, "4"), (8, "8")];

/// The choices for how thinking and tool calls show, as the select lists them.
const ACTIVITY_MODES: &[(ActivityMode, &str)] =
    &[(ActivityMode::Summary, "Summary"), (ActivityMode::Visible, "Visible"), (ActivityMode::Hidden, "Hidden")];

/// Pauses offered before an edit saves itself, in milliseconds.
const SAVE_DELAYS: &[(u64, &str)] = &[(500, "0.5 s"), (1000, "1 s"), (3000, "3 s")];
pub(super) const DEFAULT_SAVE_DELAY: u64 = 1000;

/// The sidebar beside the page; folded, it is as wide as the project rail.
const SIDEBAR: f32 = 212.;

/// The pages of settings, in the sidebar's order.
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum Section {
    #[default]
    Appearance,
    Editor,
    Chat,
}
impl Section {
    const ALL: [Section; 3] = [Section::Appearance, Section::Editor, Section::Chat];
    fn title(self) -> &'static str {
        match self {
            Section::Appearance => "Appearance",
            Section::Editor => "Editor",
            Section::Chat => "Chat",
        }
    }
    fn icon(self) -> Icon {
        match self {
            Section::Appearance => IconName::Palette.into(),
            Section::Editor => IconName::File.into(),
            Section::Chat => Glyph::Message.into(),
        }
    }
}

/// One setting: where it lives, what it's called and does, and its control.
struct Row {
    section: Section,
    group: &'static str,
    title: &'static str,
    description: &'static str,
    /// What else to find it by.
    also: &'static str,
    /// The room its control needs. The description gets what is left as a
    /// fixed width: wrapped text in a flex column is measured before the
    /// column has its width, and runs into the control.
    width: f32,
    control: AnyElement,
}
impl Row {
    fn matches(&self, query: &str) -> bool {
        [self.title, self.description, self.also, self.group, self.section.title()].iter().any(|t| t.to_lowercase().contains(query))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FontRole {
    Ui,
    Mono,
    /// Open files and diffs; unset follows `Mono`.
    Editor,
    /// Terminals; unset follows `Mono`.
    Terminal,
}

/// `text` with what the search found in it marked.
fn found(colors: Palette, text: &'static str, query: &str) -> StyledText {
    let mark = HighlightStyle { background_color: Some(Hsla::from(rgb(colors.blue)).opacity(0.2)), ..Default::default() };
    StyledText::new(text).with_highlights(search::find(text, query).into_iter().map(|at| (at, mark)))
}

/// A setting on a page `page` wide.
fn setting(colors: Palette, page: f32, query: &str, r: Row) -> Div {
    let name = r.title;
    row()
        .debug_selector(move || format!("pref-row:{name}"))
        .w_full()
        .gap(px(GAP))
        .px(px(INSET))
        .py(px(11.))
        .child(
            col()
                .w(px((page - INSET * 2. - GAP - r.width).max(120.)))
                .flex_shrink_0()
                .gap(px(2.))
                .child(div().font_weight(FontWeight::MEDIUM).child(found(colors, r.title, query)))
                .child(
                    div()
                        .text_size(px(crate::theme::scaled_ui(12.5)))
                        .line_height(relative(1.45))
                        .text_color(rgb(colors.muted))
                        .child(found(colors, r.description, query)),
                ),
        )
        // Controls sit against the right edge, whatever their width.
        .child(row().flex_1().min_w_0().justify_end().child(r.control))
}

/// Rows that go together, on a faint ground under a quiet name.
fn group(colors: Palette, title: String, rows: impl IntoIterator<Item = impl IntoElement>) -> Div {
    col()
        .child(div().px(px(INSET)).pb(px(6.)).text_size(px(crate::theme::scaled_ui(12.5))).text_color(rgb(colors.muted)).child(title))
        .child(col().w_full().py_1().rounded(px(12.)).bg(rgb(colors.panel)).children(rows))
}

/// A menu's button: the choice made, a font's set in that font.
fn picker(colors: Palette, id: &'static str, family: SharedString, label: SharedString) -> Stateful<Div> {
    row()
        .id(id)
        .h(px(28.))
        .w(px(PICKER))
        .pl(px(10.))
        .pr(px(8.))
        .gap_2()
        .rounded(px(8.))
        .bg(rgb(colors.border))
        .cursor_pointer()
        .hover(|s| s.bg(rgb(colors.popover_border)))
        .child(one_line(label, 18.).flex_1().min_w_0().font_family(family))
        .child(icon(IconName::ChevronsUpDown).size(px(12.)).text_color(rgb(colors.muted)))
}

/// A few choices side by side, the one made lifted.
fn choices<T: Copy + PartialEq + 'static>(
    id: &'static str,
    all: &[(T, &'static str)],
    now: T,
    set: fn(&mut Workspace, T, &mut Context<Workspace>),
    cx: &mut Context<Workspace>,
) -> AnyElement {
    let colors = palette(cx);
    let lifted = if colors.dark { colors.popover_border } else { colors.background };
    row()
        .flex_shrink_0()
        .p(px(2.))
        .rounded(px(8.))
        .bg(rgb(colors.border))
        .children(all.iter().enumerate().map(|(i, &(choice, name))| {
            let on = choice == now;
            row()
                .id((id, i))
                .debug_selector(move || format!("{id}-{i}"))
                .h(px(24.))
                .min_w(px(40.))
                .px(px(INSET))
                .justify_center()
                .whitespace_nowrap()
                .rounded(px(6.))
                .cursor_pointer()
                .text_color(rgb(if on { colors.text } else { colors.muted }))
                .when(on, |s| s.bg(rgb(lifted)).shadow_xs())
                .when(!on, |s| s.hover(|s| s.text_color(rgb(colors.text))))
                .child(name)
                .on_click(cx.listener(move |s, _, _, cx| set(s, choice, cx)))
        }))
        .into_any_element()
}

impl Workspace {
    /// Open settings in a window of its own, or bring that window forward.
    pub(super) fn open_prefs(&mut self, _: &OpenPreferences, _: &mut Window, cx: &mut Context<Self>) {
        self.popup = None;
        if let Some(window) = self.prefs_window {
            cx.defer(move |cx| {
                let _ = window.update(cx, |_, window, _| window.activate_window());
            });
            return;
        }
        if self.prefs_open {
            // On its way.
            return;
        }
        self.prefs_open = true;
        // Opened once this update is over: the window draws the workspace
        // straight away, and can't while it's being updated.
        let workspace = cx.entity();
        cx.defer(move |cx| {
            let bounds = Bounds::centered(None, size(px(SIDEBAR + PAGE + MARGIN * 2. + RIM), px(700.)), cx);
            let build = {
                let workspace = workspace.clone();
                move |window: &mut Window, cx: &mut App| {
                    window.set_window_title("Settings");
                    crate::theme::sync(window, cx);
                    window.observe_window_appearance(crate::theme::sync).detach();
                    // The search box belongs to this window, made fresh with it.
                    let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search settings…"));
                    workspace.update(cx, |s, cx| {
                        cx.observe(&search, |_, _, cx| cx.notify()).detach();
                        s.prefs_search = search.clone();
                        s.prefs_page_scroll.set_offset(point(px(0.), px(0.)));
                    });
                    // Folded, the search box isn't there to type in.
                    if !workspace.read(cx).settings.settings_folded {
                        search.update(cx, |s, cx| s.focus(window, cx));
                    }
                    let view = cx.new(|_| PreferencesWindow { workspace: workspace.clone() });
                    let (weak, here) = (workspace.downgrade(), window.window_handle());
                    cx.observe_release(&view, move |_, cx| {
                        let _ = weak.update(cx, |s, cx| s.prefs_closed(here, cx));
                    })
                    .detach();
                    cx.new(|cx| Root::new(view, window, cx))
                }
            };
            let options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitleBar::title_bar_options()),
                window_min_size: Some(size(px(SIDEBAR + 560.), px(360.))),
                is_minimizable: false,
                ..Default::default()
            };
            let opened = cx.open_window(options, build);
            cx.spawn(async move |cx| {
                let opened = opened.await;
                cx.update(|cx| workspace.update(cx, |s, cx| {
                    match opened {
                        Ok(handle) => s.prefs_window = Some(handle.into()),
                        Err(e) => {
                            eprintln!("couldn't open the settings window: {e}");
                            s.prefs_open = false;
                        }
                    }
                    cx.notify();
                }));
            })
            .detach();
        });
    }
    /// The settings window has gone, closed by its button, ⌘ W or esc.
    fn prefs_closed(&mut self, window: AnyWindowHandle, cx: &mut Context<Self>) {
        if self.prefs_window.is_some_and(|w| w != window) {
            return;
        }
        self.prefs_open = false;
        self.prefs_window = None;
        if self.popup_window == Some(window) {
            self.popup = None;
            self.popup_window = None;
        }
        cx.notify();
    }
    /// Show `section`'s page, leaving any search.
    fn show_prefs_section(&mut self, section: Section, window: &mut Window, cx: &mut Context<Self>) {
        self.prefs_section = section;
        self.prefs_search.update(cx, |s, cx| s.set_value("", window, cx));
        self.prefs_page_scroll.set_offset(point(px(0.), px(0.)));
        cx.notify();
    }
    /// Fold the sidebar to its icons, or open it again; kept for next time.
    fn fold_prefs(&mut self, folded: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.settings.settings_folded = folded;
        let _ = self.settings.save();
        if folded {
            // The search box goes, so its keys do too.
            self.prefs_focus.focus(window, cx);
        }
        cx.notify();
    }
    /// Open the settings file itself in a tab, for what has no control here.
    fn edit_settings_file(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        let Some(path) = crate::settings::dir().map(|d| d.join("settings.json")) else { return };
        if !path.exists() {
            let _ = self.settings.save();
        }
        self.open(TabKind::File(path), cx);
        // The tab is in the main window: bring that forward, settings staying open behind it.
        if let Some(main) = self.main_window {
            cx.defer(move |cx| {
                let _ = main.update(cx, |_, window, _| window.activate_window());
            });
        }
    }
    /// Pick a font for `role`; `None` goes back to the default. Saved at once.
    fn set_font(&mut self, role: FontRole, family: Option<String>, cx: &mut Context<Self>) {
        match role {
            FontRole::Ui => self.settings.ui_font = family,
            FontRole::Mono => self.settings.mono_font = family,
            FontRole::Editor => self.settings.editor_font = family,
            FontRole::Terminal => self.settings.terminal_font = family,
        }
        let _ = self.settings.save();
        self.apply_typography(cx);
        cx.notify();
    }

    fn apply_typography(&self, cx: &mut Context<Self>) {
        crate::theme::set_fonts(
            self.settings.ui_font.as_deref(),
            self.settings.mono_font.as_deref(),
            self.settings.ui_font_size,
            self.settings.mono_font_size,
            self.settings.mono_font_weight,
            cx,
        );
        crate::theme::set_editor_font(self.settings.editor_font.as_deref(), self.settings.editor_font_size, cx);
        crate::theme::set_terminal_font(self.settings.terminal_font.as_deref(), self.settings.terminal_font_size, cx);
    }

    fn set_mono_weight(&mut self, weight: u16, cx: &mut Context<Self>) {
        self.settings.mono_font_weight = (weight != 400).then_some(weight);
        let _ = self.settings.save();
        self.apply_typography(cx);
        cx.notify();
    }

    fn mono_weight_picker(&self, cx: &mut Context<Self>) -> Div {
        let colors = palette(cx);
        let current = self.settings.mono_font_weight.unwrap_or(400);
        let label = MONO_WEIGHTS.iter().find(|(w, _)| *w == current).map_or("Regular", |(_, n)| *n);
        self.popover_trigger(
            "pref-mono-weight",
            picker(colors, "pref-mono-weight-button", crate::theme::ui_font(), label.into()),
            Anchor::TopRight,
            PICKER,
            None,
            move |_, weak, _| {
                MONO_WEIGHTS
                    .iter()
                    .map(|&(weight, name)| {
                        let weak = weak.clone();
                        MenuEntry::Item(Item::new(name).checked(current == weight).on_click(move |_, cx| {
                            let _ = weak.update(cx, |s, cx| s.set_mono_weight(weight, cx));
                        }))
                    })
                    .collect()
            },
            cx,
        )
    }

    fn font_size(&self, role: FontRole) -> f32 {
        match role {
            FontRole::Ui => self.settings.ui_font_size.unwrap_or(crate::theme::UI_SIZE),
            FontRole::Mono => self.settings.mono_font_size.unwrap_or(crate::theme::MONO_SIZE),
            FontRole::Editor => self.settings.editor_font_size.unwrap_or_else(|| self.font_size(FontRole::Mono)),
            FontRole::Terminal => self.settings.terminal_font_size.unwrap_or_else(|| self.font_size(FontRole::Mono)),
        }
    }

    fn set_font_size(&mut self, role: FontRole, size: Option<f32>, cx: &mut Context<Self>) {
        match role {
            FontRole::Ui => self.settings.ui_font_size = size,
            FontRole::Mono => self.settings.mono_font_size = size,
            FontRole::Editor => self.settings.editor_font_size = size,
            FontRole::Terminal => self.settings.terminal_font_size = size,
        }
        let _ = self.settings.save();
        self.apply_typography(cx);
        cx.notify();
    }

    fn font_size_picker(&self, role: FontRole, cx: &mut Context<Self>) -> Div {
        let colors = palette(cx);
        let size = self.font_size(role);
        let (minus, plus, min, max) = match role {
            FontRole::Ui => ("pref-ui-size-minus", "pref-ui-size-plus", 11., 16.),
            FontRole::Mono => ("pref-mono-size-minus", "pref-mono-size-plus", 10., 16.),
            FontRole::Editor => ("pref-editor-size-minus", "pref-editor-size-plus", 10., 16.),
            FontRole::Terminal => ("pref-terminal-size-minus", "pref-terminal-size-plus", 10., 18.),
        };
        let step = |id: &'static str, sign: &'static str, to: f32, can: bool, cx: &mut Context<Self>| {
            row()
                .id(id)
                .debug_selector(move || id.into())
                .w(px(24.))
                .h_full()
                .justify_center()
                .text_color(rgb(if can { colors.muted } else { colors.quiet }))
                .child(sign)
                .when(!can, |s| s.opacity(0.5))
                .when(can, |s| {
                    s.cursor_pointer().hover(|s| s.text_color(rgb(colors.text))).on_click(cx.listener(move |s, _, _, cx| s.set_font_size(role, Some(to), cx)))
                })
        };
        row()
            .w(px(STEPPER))
            .h(px(28.))
            .flex_shrink_0()
            .rounded(px(8.))
            .bg(rgb(colors.border))
            .child(step(minus, "−", (size - 1.).max(min), size > min, cx))
            .child(row().flex_1().justify_center().child(format!("{size:.0}")))
            .child(step(plus, "+", (size + 1.).min(max), size < max, cx))
    }

    /// A font and its size.
    fn font_controls(&self, role: FontRole, cx: &mut Context<Self>) -> AnyElement {
        row().flex_shrink_0().gap(px(6.)).child(self.font_picker(role, cx)).child(self.font_size_picker(role, cx)).into_any_element()
    }

    fn reset_typography(&mut self, cx: &mut Context<Self>) {
        self.settings.ui_font = None;
        self.settings.mono_font = None;
        self.settings.ui_font_size = None;
        self.settings.mono_font_size = None;
        self.settings.mono_font_weight = None;
        let _ = self.settings.save();
        self.apply_typography(cx);
        cx.notify();
    }

    fn apply_indentation(&mut self) {
        syntax::set_indentation(
            self.settings.tab_width.unwrap_or(syntax::DEFAULT_TAB_WIDTH),
            self.settings.indent_guides.unwrap_or(true),
        );
        // Open files hold their lines tab-expanded; lay them out again, from
        // the text they hold (an editor's may not be saved).
        for view in self.files.values_mut() {
            if let Ok(file) = view {
                *view = Ok(Rc::new(FileView::from_text(file.text.clone())));
            }
        }
    }

    fn set_tab_width(&mut self, width: usize, cx: &mut Context<Self>) {
        self.settings.tab_width = (width != syntax::DEFAULT_TAB_WIDTH).then_some(width);
        let _ = self.settings.save();
        self.apply_indentation();
        cx.notify();
    }

    fn set_indent_guides(&mut self, on: bool, cx: &mut Context<Self>) {
        self.settings.indent_guides = (!on).then_some(false);
        let _ = self.settings.save();
        self.apply_indentation();
        cx.notify();
    }

    fn indent_guides_switch(&self, cx: &mut Context<Self>) -> Div {
        let this = cx.weak_entity();
        row().child(Switch::new("indent-guides").color(rgb(palette(cx).blue)).checked(syntax::show_guides()).on_click(move |on, _, cx| {
            let on = *on;
            let _ = this.update(cx, |s, cx| s.set_indent_guides(on, cx));
        }))
    }

    fn set_notifications(&mut self, on: bool, cx: &mut Context<Self>) {
        self.settings.notifications = (!on).then_some(false);
        let _ = self.settings.save();
        cx.notify();
    }

    fn notifications_switch(&self, cx: &mut Context<Self>) -> Div {
        let this = cx.weak_entity();
        let on = self.settings.notifications != Some(false);
        row().child(Switch::new("notifications").color(rgb(palette(cx).blue)).checked(on).on_click(move |on, _, cx| {
            let on = *on;
            let _ = this.update(cx, |s, cx| s.set_notifications(on, cx));
        }))
    }

    pub(super) fn set_missions(&mut self, on: bool, cx: &mut Context<Self>) {
        self.settings.missions = (!on).then_some(false);
        let _ = self.settings.save();
        if !on {
            self.close_mission(cx);
        }
        cx.notify();
    }

    fn missions_switch(&self, cx: &mut Context<Self>) -> Div {
        let this = cx.weak_entity();
        row().child(Switch::new("missions").color(rgb(palette(cx).blue)).checked(self.missions_on()).on_click(move |on, _, cx| {
            let on = *on;
            let _ = this.update(cx, |s, cx| s.set_missions(on, cx));
        }))
    }

    fn set_follow_up_mode(&mut self, mode: FollowUpMode, cx: &mut Context<Self>) {
        self.settings.follow_up_mode = mode;
        let _ = self.settings.save();
        cx.notify();
    }

    fn set_confetti(&mut self, confetti: Confetti, cx: &mut Context<Self>) {
        self.settings.confetti = confetti;
        let _ = self.settings.save();
        if confetti != Confetti::Off {
            self.throw_confetti(cx);
        }
        cx.notify();
    }

    fn set_save_mode(&mut self, mode: SaveMode, cx: &mut Context<Self>) {
        self.settings.save_mode = mode;
        let _ = self.settings.save();
        cx.notify();
    }

    fn set_save_delay(&mut self, ms: u64, cx: &mut Context<Self>) {
        self.settings.save_delay_ms = (ms != DEFAULT_SAVE_DELAY).then_some(ms);
        let _ = self.settings.save();
        cx.notify();
    }

    fn set_activity(&mut self, mode: ActivityMode, cx: &mut Context<Self>) {
        self.settings.activity = mode;
        let _ = self.settings.save();
        cx.notify();
    }

    /// The menu for one font: a default, suggestions that are installed, then everything.
    fn font_menu(&self, role: FontRole, weak: WeakEntity<Workspace>, cx: &App) -> Vec<MenuEntry> {
        let names = self.font_names.get_or_init(|| {
            let mut names: Vec<String> = cx.text_system().all_font_names().into_iter().filter(|n| !n.starts_with('.')).collect();
            names.sort_by_key(|n| n.to_lowercase());
            names.dedup();
            names
        });
        let current = match role {
            FontRole::Ui => self.settings.ui_font.clone(),
            FontRole::Mono => self.settings.mono_font.clone(),
            FontRole::Editor => self.settings.editor_font.clone(),
            FontRole::Terminal => self.settings.terminal_font.clone(),
        };
        let item = |label: String, family: Option<String>, preview: Option<String>| {
            let weak = weak.clone();
            let checked = current == family;
            let item = Item::new(label).checked(checked).on_click(move |_, cx| {
                let family = family.clone();
                let _ = weak.update(cx, |s, cx| s.set_font(role, family, cx));
            });
            // Suggestions preview themselves; the full list doesn't, as loading
            // every installed family just to open a menu is slow.
            MenuEntry::Item(match preview {
                Some(f) => item.font(f),
                None => item,
            })
        };
        let (default, default_family, suggested) = match role {
            FontRole::Ui => ("System default", SYSTEM_UI, SUGGESTED_UI),
            FontRole::Mono => (DEFAULT_MONO_LABEL, DEFAULT_MONO, SUGGESTED_MONO),
            FontRole::Editor | FontRole::Terminal => ("Same as code font", self.settings.mono_font.as_deref().unwrap_or(DEFAULT_MONO), SUGGESTED_MONO),
        };
        let mut out = vec![item(default.into(), None, Some(default_family.into()))];
        let installed: Vec<&str> = suggested.iter().copied().filter(|f| *f != default_family && names.iter().any(|n| n == f)).collect();
        if !installed.is_empty() {
            out.push(MenuEntry::Label("Suggested".into()));
            out.extend(installed.into_iter().map(|f| item(f.into(), Some(f.into()), Some(f.into()))));
        }
        out.push(MenuEntry::Separator);
        out.push(MenuEntry::Label("All installed fonts".into()));
        out.extend(names.iter().map(|n| item(n.clone(), Some(n.clone()), None)));
        out
    }

    fn font_picker(&self, role: FontRole, cx: &mut Context<Self>) -> Div {
        let colors = palette(cx);
        let (anchor, id, family, label) = match role {
            FontRole::Ui => (
                "pref-ui-font",
                "pref-ui-font-button",
                crate::theme::ui_font(),
                self.settings.ui_font.clone().unwrap_or_else(|| "System default".into()),
            ),
            FontRole::Mono => (
                "pref-mono-font",
                "pref-mono-font-button",
                mono(),
                self.settings.mono_font.clone().unwrap_or_else(|| DEFAULT_MONO.into()),
            ),
            FontRole::Editor => (
                "pref-editor-font",
                "pref-editor-font-button",
                // Unset, it's words rather than a font's name.
                if self.settings.editor_font.is_some() { crate::theme::editor_family() } else { crate::theme::ui_font() },
                self.settings.editor_font.clone().unwrap_or_else(|| "Same as code font".into()),
            ),
            FontRole::Terminal => (
                "pref-terminal-font",
                "pref-terminal-font-button",
                // Unset, it's words rather than a font's name.
                if self.settings.terminal_font.is_some() { crate::theme::terminal_family() } else { crate::theme::ui_font() },
                self.settings.terminal_font.clone().unwrap_or_else(|| "Same as code font".into()),
            ),
        };
        self.popover_trigger(
            anchor,
            picker(colors, id, family, label.into()),
            Anchor::TopRight,
            300.,
            Some("Search fonts…"),
            move |s, weak, cx| s.font_menu(role, weak, cx),
            cx,
        )
    }

    /// Prose in the interface font and highlighted code in the code font.
    fn font_preview(&self, colors: Palette, page: f32) -> Div {
        let styles = syntax::cached("rust", SAMPLE);
        let code = syntax::lines(SAMPLE).into_iter().enumerate().map(|(n, line)| {
            let marks = styles.as_ref().and_then(|s| s.line(colors.dark, n)).unwrap_or_default();
            div().whitespace_nowrap().child(StyledText::new(line).with_highlights(marks))
        });
        let sample = col()
            .w_full()
            .px(px(INSET))
            .py(px(8.))
            .gap(px(INSET))
            .child(
                div()
                    .w(px(page - INSET * 2.))
                    .line_height(relative(1.55))
                    .child("The chat tab stays pinned; files and diffs open beside it. Opening one that is already open focuses its tab."),
            )
            .child(
                div()
                    .p(px(INSET))
                    .rounded(px(8.))
                    .bg(rgb(colors.background))
                    .overflow_hidden()
                    .mono_font()
                    .text_size(px(crate::theme::mono_size()))
                    .line_height(relative(1.5))
                    .text_color(rgb(colors.code))
                    .children(code),
            );
        group(colors, "Preview".into(), [sample])
    }

    /// Every setting, in the order the pages list them.
    fn pref_rows(&self, cx: &mut Context<Self>) -> Vec<Row> {
        use Section::*;
        const SWITCH: f32 = 40.;
        // Choices are as wide as their names, which grow with the interface.
        let wide = crate::theme::scaled_ui;
        let row = |section, group, title, description, also, width, control: AnyElement| Row { section, group, title, description, also, width, control };
        let mut rows = vec![
            row(Appearance, "Fonts", "Interface font", "The transcript, menus, tabs and panels.", "Interface font size", FONT, self.font_controls(FontRole::Ui, cx)),
            row(Appearance, "Fonts", "Code font", "Code blocks in replies, and paths.", "Code font size", FONT, self.font_controls(FontRole::Mono, cx)),
            row(Appearance, "Fonts", "Code font weight", "Families without it use their nearest one.", "", PICKER, self.mono_weight_picker(cx).into_any_element()),
            row(Appearance, "Terminal", "Terminal font", "Follows the code font until you pick one.", "Terminal font size", FONT, self.font_controls(FontRole::Terminal, cx)),
            row(Editor, "Font", "Editor font", "Open files and diffs. Follows the code font.", "Editor font size", FONT, self.font_controls(FontRole::Editor, cx)),
            row(
                Editor,
                "Code",
                "Tab width",
                "Columns a tab spans in files, diffs and code blocks.",
                "",
                wide(130.),
                choices("pref-tab-width", TAB_WIDTHS, syntax::tab_width(), Self::set_tab_width, cx),
            ),
            row(Editor, "Code", "Indent guides", "Faint vertical lines at each indent level.", "", SWITCH, self.indent_guides_switch(cx).into_any_element()),
            row(
                Editor,
                "Editing",
                "Save edits",
                chat_core::text!("When a file you’re editing is written to disk. {} saves at any time.", keys("secondary-s")),
                "",
                wide(315.),
                choices(
                    "pref-save-mode",
                    &[
                        (SaveMode::FocusChange, SaveMode::FocusChange.name()),
                        (SaveMode::AfterDelay, SaveMode::AfterDelay.name()),
                        (SaveMode::Manual, chat_core::text!("Only {}", keys("secondary-s"))),
                    ],
                    self.settings.save_mode,
                    Self::set_save_mode,
                    cx,
                ),
            ),
        ];
        if self.settings.save_mode == SaveMode::AfterDelay {
            rows.push(row(
                Editor,
                "Editing",
                "Save delay",
                "How long typing pauses before the file is saved.",
                "",
                wide(180.),
                choices("pref-save-delay", SAVE_DELAYS, self.save_delay().as_millis() as u64, Self::set_save_delay, cx),
            ));
        }
        rows.extend([
            row(
                Editor,
                "Git",
                "Confetti on push",
                "A little celebration when a push or sync lands.",
                "",
                wide(275.),
                choices(
                    "pref-confetti",
                    &[(Confetti::Button, "From the button"), (Confetti::Window, "Full window"), (Confetti::Off, "Off")],
                    self.settings.confetti,
                    Self::set_confetti,
                    cx,
                ),
            ),
            row(
                Chat,
                "Messages",
                "While the agent is working",
                "Queue waits for the current turn to finish. Steer sends to the running turn when the agent supports it.",
                "",
                wide(135.),
                choices("pref-follow-up", &[(FollowUpMode::Queue, "Queue"), (FollowUpMode::Steer, "Steer")], self.settings.follow_up_mode, Self::set_follow_up_mode, cx),
            ),
            row(
                Chat,
                "Messages",
                "Thinking and tool calls",
                "Summary shows them during a turn, then folds them into one line. Edits stay listed either way.",
                "",
                wide(230.),
                choices("pref-activity", ACTIVITY_MODES, self.settings.activity, Self::set_activity, cx),
            ),
            row(
                Chat,
                "Notifications",
                "Notify when a thread needs you",
                "When a turn finishes or the agent asks a question while you’re looking elsewhere. Click one to open the thread.",
                "",
                SWITCH,
                self.notifications_switch(cx).into_any_element(),
            ),
            row(
                Chat,
                "Missions",
                "Missions",
                "Tiny memory games that arrive in the rail’s mail icon now and then while agents work.",
                "",
                SWITCH,
                self.missions_switch(cx).into_any_element(),
            ),
        ]);
        rows
    }

    /// The sidebar, `width` wide: search, a row per section, and the settings
    /// file at the foot. Its names go as it folds, leaving the icons.
    fn prefs_sidebar(&self, width: f32, open: f32, query: &str, rows: &[Row], cx: &mut Context<Self>) -> Div {
        let colors = palette(cx);
        let folded = open == 0.;
        let entry = |id: SharedString, glyph: Icon, name: &'static str, on: bool, count: usize| {
            let selector = id.clone();
            row()
                .id(id)
                .debug_selector(move || selector.to_string())
                .h(px(30.))
                .flex_shrink_0()
                .px(px(8. + 3. * (1. - open)))
                .gap_2()
                .rounded(px(5.))
                .overflow_hidden()
                .cursor_pointer()
                .when(on, |s| s.bg(rgb(colors.border)))
                .when(!on, |s| s.hover(|s| s.bg(rgb(colors.hover))))
                .child(icon(glyph).flex_shrink_0().text_color(rgb(if on { colors.text } else { colors.muted })))
                .when(!folded, |s| {
                    s.child(div().flex_1().min_w_0().whitespace_nowrap().opacity(open).child(name))
                        .when(count > 0, |s| s.child(label(colors, count.to_string()).opacity(open).text_color(rgb(colors.quiet))))
                })
                .when(folded, |s| s.tooltip(move |w, cx| Tooltip::new(name).build(w, cx)))
        };
        let searching = !query.is_empty();
        let search = if folded {
            entry("prefs-search".into(), IconName::Search.into(), "Search settings", searching, 0)
                .h(px(34.))
                .on_click(cx.listener(|s, _, window, cx| {
                    s.fold_prefs(false, window, cx);
                    s.prefs_search.update(cx, |s, cx| s.focus(window, cx));
                }))
                .into_any_element()
        } else {
            row()
                .h(px(34.))
                .flex_shrink_0()
                .rounded(px(11.))
                .overflow_hidden()
                .bg(rgb(if colors.dark { colors.panel } else { colors.background }))
                .child(
                    gpui_component::input::Input::new(&self.prefs_search)
                        .flex_1()
                        .small()
                        .appearance(false)
                        .prefix(icon(IconName::Search).text_color(rgb(colors.muted)))
                        .cleanable(true),
                )
                .into_any_element()
        };
        let sections = Section::ALL.map(|section| {
            let count = if searching { rows.iter().filter(|r| r.section == section && r.matches(query)).count() } else { 0 };
            let on = !searching && self.prefs_section == section;
            entry(format!("prefs-section-{}", section.title()).into(), section.icon(), section.title(), on, count)
                .on_click(cx.listener(move |s, _, window, cx| s.show_prefs_section(section, window, cx)))
        });
        col()
            .w(px(width))
            .flex_shrink_0()
            .h_full()
            .px_2()
            .pb_2()
            .child(search)
            .child(col().pt(px(12.)).gap(px(2.)).children(sections))
            .child(div().flex_1())
            .child(
                entry("edit-settings-file".into(), Glyph::FileJson.into(), "Edit settings.json", false, 0)
                    .text_color(rgb(colors.muted))
                    .on_click(cx.listener(|s, _, w, cx| s.edit_settings_file(w, cx))),
            )
    }

    /// The whole window: the title bar, then the sidebar and the page, on a
    /// sheet that reaches up beside the window's buttons. `open` goes from 0,
    /// folded to its icons, to 1.
    fn preferences_view(&self, open: f32, window: &Window, cx: &mut Context<Self>) -> Div {
        const TOGGLE: f32 = 40.;
        let colors = palette(cx);
        let query = self.prefs_search.read(cx).value().trim().to_lowercase();
        let searching = !query.is_empty();
        let rows = self.pref_rows(cx);

        // Where the title stands taller than the sheet beside it, an inward
        // curve joins the two, as in the main window.
        let side = RAIL + (SIDEBAR - RAIL) * open;
        let start = side.max(TITLE_PADDING + TOGGLE);
        let end = WINDOW_BUTTONS.max(RIM);
        let [left, right] = [start - side, end - RIM].map(|step| (step / 2.).min(CURVE));
        // The page keeps its width, centered, as the sheet grows.
        let sheet = f32::from(window.viewport_size().width) - side - RIM;
        let page = (sheet - MARGIN * 2.).min(PAGE);
        let margin = (sheet - page) / 2.;

        let sidebar = self.prefs_sidebar(side, open, &query, &rows, cx);
        let mut body = col().w(px(page)).gap(px(20.));
        let section = self.prefs_section;
        if searching {
            let mut hits = rows.into_iter().filter(|r| r.matches(&query)).peekable();
            if hits.peek().is_none() {
                body = body.child(
                    col()
                        .pt(px(180.))
                        .items_center()
                        .gap_1()
                        .child(div().font_weight(FontWeight::MEDIUM).child(format!("No settings match “{query}”")))
                        .child(label(colors, "Anything without a control here is in settings.json.")),
                );
            }
            while let Some(first) = hits.next() {
                let (of, name) = (first.section, first.group);
                let mut together = vec![setting(colors, page, &query, first)];
                while let Some(r) = hits.next_if(|r| r.section == of && r.group == name) {
                    together.push(setting(colors, page, &query, r));
                }
                body = body.child(group(colors, format!("{} · {name}", of.title()), together));
            }
        } else {
            if section == Section::Appearance {
                body = body.child(self.font_preview(colors, page));
            }
            let mut rows = rows.into_iter().filter(|r| r.section == section).peekable();
            while let Some(first) = rows.next() {
                let name = first.group;
                let mut together = vec![setting(colors, page, "", first)];
                while let Some(r) = rows.next_if(|r| r.group == name) {
                    together.push(setting(colors, page, "", r));
                }
                body = body.child(group(colors, name.into(), together));
            }
        }
        let customised = self.settings.ui_font.is_some()
            || self.settings.mono_font.is_some()
            || self.settings.ui_font_size.is_some()
            || self.settings.mono_font_size.is_some()
            || self.settings.mono_font_weight.is_some();
        let joint = |curve: f32| div().absolute().bottom_0().size(px(curve)).bg(rgb(colors.background));
        let title = row()
            .relative()
            .flex_1()
            .min_w_0()
            .h(px(42.))
            .mt(px(6.))
            .mr(px(end - WINDOW_BUTTONS))
            .pl(px((side + margin + INSET - start).max(16.)))
            .pr(px((margin - (end - RIM)).max(8.)))
            .rounded_t(px(CURVE))
            .bg(rgb(colors.background))
            .child(joint(left).left(px(-left)).child(div().size_full().rounded_br(px(left)).bg(rgb(colors.chrome))))
            .child(joint(right).right(px(-right)).child(div().size_full().rounded_bl(px(right)).bg(rgb(colors.chrome))))
            .child(
                div()
                    .flex_1()
                    .text_size(px(crate::theme::scaled_ui(15.)))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(if searching { "Results" } else { section.title() }),
            )
            .when(!searching && section == Section::Appearance && customised, |s| {
                s.child(
                    label(colors, "Restore defaults")
                        .id("reset-fonts")
                        .debug_selector(|| "reset-fonts".into())
                        // A click, not part of the title bar Windows drags by.
                        .occlude()
                        .px_2()
                        .py_1()
                        .rounded(px(5.))
                        .cursor_pointer()
                        .hover(|s| s.bg(rgb(colors.hover)).text_color(rgb(colors.text)))
                        .on_click(cx.listener(|s, _, _, cx| s.reset_typography(cx))),
                )
            });
        let folded = self.settings.settings_folded;
        let bar = TitleBar::new().h(px(48.)).bg(rgb(colors.chrome)).border_0().child(
            row()
                .w_full()
                .min_w_0()
                .child(
                    row().w(px(start - TITLE_PADDING)).flex_shrink_0().child(
                        toggle(colors, "toggle-prefs-sidebar", IconName::PanelLeft, chat_core::text!("Toggle sidebar · {}", keys("secondary-b")), false)
                            .occlude()
                            .size(px(28.))
                            .when(folded, |s| s.bg(rgb(colors.hover)))
                            .on_click(cx.listener(move |s, _, window, cx| s.fold_prefs(!folded, window, cx))),
                    ),
                )
                .child(title),
        );
        let main = div()
            .relative()
            .flex_1()
            .min_w_0()
            .h_full()
            .rounded_b(px(CURVE))
            .rounded_tl(px(left))
            .rounded_tr(px(right))
            .mr(px(RIM))
            .overflow_hidden()
            .bg(rgb(colors.background))
            .child(
                div()
                    .id("prefs-content")
                    .size_full()
                    .overflow_y_scroll().map(own_axis)
                    .track_scroll(&self.prefs_page_scroll)
                    .pl(px(margin))
                    .pt_1()
                    .pb(px(32.))
                    .child(body),
            )
            .children(scroll_fades(colors.background, PAGE_FADE, &self.prefs_page_scroll));
        col()
            .size_full()
            .child(bar)
            .child(div().flex().flex_1().min_h_0().pb(px(RIM)).child(sidebar).child(main))
    }
}

/// The settings window: a frame around the workspace's settings, redrawn
/// whenever the workspace changes.
pub struct PreferencesWindow {
    workspace: Entity<Workspace>,
}

impl Render for PreferencesWindow {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = palette(cx);
        let here = window.window_handle();
        let open = fold("prefs-fold", !self.workspace.read(cx).settings.settings_folded, window, cx);
        let (body, overlays, focus) =
            self.workspace.update(cx, |s, cx| (s.preferences_view(open, window, cx), s.window_overlays(here, cx), s.prefs_focus.clone()));
        if window.focused(cx).is_none() {
            focus.focus(window, cx);
        }
        let close = |window: &mut Window, cx: &mut App| {
            let here = window.window_handle();
            cx.defer(move |cx| {
                let _ = here.update(cx, |_, window, _| window.remove_window());
            });
        };
        col()
            .relative()
            .size_full()
            .bg(rgb(colors.chrome))
            .text_color(rgb(colors.text))
            .font_family(crate::theme::ui_font())
            .text_size(px(crate::theme::ui_size()))
            .track_focus(&focus)
            .on_action(move |_: &CloseTab, window, cx| close(window, cx))
            .on_action(cx.listener(|this, _: &ToggleThreads, window, cx| {
                this.workspace.update(cx, |s, cx| s.fold_prefs(!s.settings.settings_folded, window, cx))
            }))
            // ⌘ , again: already here.
            .on_action(|_: &OpenPreferences, _, _| {})
            .on_key_down(move |e: &KeyDownEvent, window, cx| {
                if e.keystroke.key == "escape" {
                    cx.stop_propagation();
                    close(window, cx);
                }
            })
            .child(body)
            .children(overlays)
    }
}
