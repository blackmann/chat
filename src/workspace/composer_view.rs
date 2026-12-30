//! The composer under the transcript, with its pickers, and what goes into
//! it: dropped and pasted files, and mention chips.
use super::ui::*;
use super::*;
use super::chat::CHAT_DROP;
use crate::{icons::Glyph, menu::{Entry, Item}, model::Retry};
use gpui_component::{Icon, IconName, tooltip::Tooltip};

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
        Mentions::Chips => format!(
            "[{}](<chip:{}|{}>)",
            escape_markdown(&mention.label),
            chat_widgets::mention::chip_icon(&mention.icon, mention.image.as_deref()),
            mention.reference.replace(['<', '>', '\n'], "")
        ),
    })
}

/// A quiet control in the composer's footer: glyph and current value.
fn option_face(colors: Palette, id: &'static str, glyph: impl Into<Icon>, text: impl Into<SharedString>, tip: &'static str, open: bool) -> Stateful<Div> {
    row()
        .id(id)
        .h(px(28.))
        .max_w(px(176.))
        .rounded(px(8.))
        .hover(|s| s.bg(rgb(colors.hover)).text_color(rgb(colors.text)))
        .px(px(7.))
        .gap(px(5.))
        .text_size(px(crate::theme::scaled_ui(12.)))
        .text_color(rgb(colors.muted))
        .cursor_pointer()
        .child(icon(glyph).size(px(13.)))
        .child(div().truncate().child(text.into()))
        .when(!open, |s| s.tooltip(move |w, cx| Tooltip::new(tip).build(w, cx)))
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

    pub(super) fn composer_view(&self, colors: Palette, thread: &Thread, window: &Window, cx: &mut Context<Self>) -> Div {
        let empty = self.composer.read(cx).value().trim().is_empty();
        let busy = thread.state.busy();
        // The composer sits low in the window, so its menus open upward.
        let agent = self.popover_trigger(
            "agent",
            option_face(colors, "agent-button", self.agent_glyph(thread.agent), self.agent_name(thread).to_string(), "Agent", self.popover_open("agent"))
                .bg(rgb(colors.hover))
                .text_color(rgb(colors.text))
                .child(icon(IconName::ChevronDown).size(px(10.)).text_color(rgb(colors.muted))),
            Anchor::BottomRight,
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
                option_face(colors, "mode-button", Glyph::ShieldCheck, setting.current_name().to_string(), "How much the agent may do before asking", self.popover_open("mode")),
                Anchor::BottomLeft,
                300.,
                None,
                move |s, weak, _| s.setting(Role::Mode).map(|setting| choices(setting, weak, true)).unwrap_or_default(),
                cx,
            )
        });
        let model = thread.settings.iter().find(|s| s.role == Role::Model).map(|setting| {
            self.popover_trigger(
                "model",
                option_face(colors, "model-button", Glyph::Sparkle, setting.current_name().to_string(), "Model", self.popover_open("model")),
                Anchor::BottomRight,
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
                option_face(colors, "effort-button", Glyph::Gauge, setting.current_name().to_string(), "Reasoning effort", self.effort_open)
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
                .size(px(30.))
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
        // And one whose turn failed, to try again.
        let retry = if empty { thread.retries().first().copied() } else { None };
        let action = match retry {
            Some(Retry::Resend) => Some(Glyph::RotateCcw),
            Some(Retry::Continue) => Some(Glyph::Play),
            None => resume.then_some(Glyph::Play),
        };
        let send = row()
            .id("send")
            .size(px(30.))
            .ml_1()
            .flex_shrink_0()
            .justify_center()
            .rounded_full()
            .map(|s| {
                if empty && action.is_none() {
                    s.bg(rgb(colors.hover)).text_color(rgb(colors.quiet))
                } else {
                    s.bg(rgb(colors.text)).text_color(rgb(colors.background)).cursor_pointer()
                }
            })
            .map(|s| match action {
                Some(glyph) => s.child(icon(glyph).size(px(12.))),
                None => s.child(icon(IconName::ArrowUp)),
            })
            .tooltip(move |w, cx| {
                let tip = if retry == Some(Retry::Resend) {
                    chat_core::text!("Try again · {}", keys("enter"))
                } else if action.is_some() {
                    chat_core::text!("Continue · {}", keys("enter"))
                } else if !busy {
                    chat_core::text!("Send · {}", keys("enter"))
                } else if follow_up == FollowUpMode::Queue || !supports_steering {
                    chat_core::text!("Queue message · {}", keys("enter"))
                } else {
                    chat_core::text!("Steer agent · {}", keys("enter"))
                };
                Tooltip::new(tip).build(w, cx)
            })
            .on_click(cx.listener(|s, _, w, cx| s.submit(&Submit, w, cx)));
        let attach = icon_button("attach-file", Glyph::Paperclip, "Attach files")
            .on_click(cx.listener(|_, _, window, cx| {
                let paths = cx.prompt_for_paths(PathPromptOptions {
                    files: true,
                    directories: false,
                    multiple: true,
                    prompt: Some("Attach".into()),
                });
                cx.spawn_in(window, async move |this, cx| {
                    if let Ok(Ok(Some(paths))) = paths.await {
                        let _ = this.update_in(cx, |s, window, cx| s.insert_dropped_paths(&paths, window, cx));
                    }
                }).detach();
            }));
        let composer = col()
            .w_full()
            .min_h(px(92.))
            .rounded(px(17.))
            .border_1()
            .border_color(rgb(colors.row_border))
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
                row()
                    .items_start()
                    .pt(px(11.))
                    .pl(px(15.))
                    .pr_3()
                    .gap_1()
                    .child(div().key_context("Composer").flex_1().min_w_0().pt(px(4.)).child(self.composer.clone()))
                    .children(stop)
                    .when(!busy || !empty, |s| s.child(send)),
            )
            .child(div().flex_1().min_h(px(8.)))
            .child(
                row()
                    .px_2()
                    .pb_2()
                    .gap(px(2.))
                    .child(attach)
                    .children(mode.map(|m| m.flex_shrink(1.).min_w_0()))
                    .child(div().flex_1())
                    .when(thread.session.is_some() && !thread.ready, |s| {
                        s.child(row().px_1().child(spinner(colors)))
                    })
                    .child(agent.flex_shrink(1.).min_w_0())
                    .children(model.map(|m| m.flex_shrink(1.).min_w_0()))
                    .children(effort.map(|e| e.flex_shrink(1.).min_w_0())),
            );
        let composer = self.with_command_menu(composer, colors, window, cx);
        self.with_mention_menu(composer, colors, window, cx)
    }
}

#[cfg(test)]
mod tests {
    use super::{Mentions, replace_file_mentions};
    use super::super::composer::Draft;
    use super::super::mentions::path_mention as file_mention;
    use std::path::Path;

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
}
