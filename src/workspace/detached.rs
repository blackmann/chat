//! A file in a window of its own, out of the tab strip: detached from a tab,
//! or opened from Finder. The workspace still holds the file's state — its
//! lines, Git marks, selection and language server — and draws the pane; this
//! window is only a frame for it, redrawn whenever the workspace changes.
use super::ui::*;
use super::*;
use crate::icons::Glyph;
use gpui_component::{Root, Sizable, TitleBar, button::{Button, ButtonVariants}};

pub struct DetachedEditor {
    workspace: Entity<Workspace>,
    path: PathBuf,
}

impl Workspace {
    /// Move the file tab at `index` into a window of its own.
    pub(super) fn detach(&mut self, index: usize, cx: &mut Context<Self>) {
        let Some(TabKind::File(path)) = self.tabs.get(index).map(|t| t.kind.clone()) else { return };
        // A pinned file can leave too: its window holds it now.
        self.tabs[index].pinned = false;
        // An editor belongs to the window it was opened in: saved and closed
        // first, unless its edits wait for ⌘ S.
        self.let_go_of_edit(&path, cx);
        // Counted as shown before the tab goes, so its state is kept.
        self.open_detached(path, cx);
        self.close(index, cx);
    }

    /// Show `path` in a window of its own, or bring its window forward.
    pub fn open_detached(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        match self.detached.get(&path) {
            Some(Some(window)) => {
                let window = *window;
                cx.defer(move |cx| {
                    let _ = window.update(cx, |_, window, _| window.activate_window());
                });
                return;
            }
            // On its way.
            Some(None) => return,
            None => {}
        }
        if !self.files.contains_key(&path) {
            self.load_file(path.clone(), cx);
            self.lsp_open(&path, cx);
        }
        // Held for the window from now, so closing its tab keeps the file.
        self.detached.insert(path.clone(), None);
        // Opened once this update is over: the window draws the workspace
        // straight away, and can't while it's being updated.
        let workspace = cx.entity();
        cx.defer(move |cx| {
            let title = path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |n| n.to_string_lossy().into_owned());
            let bounds = Bounds::centered(None, size(px(900.), px(760.)), cx);
            let build = {
                let (workspace, path) = (workspace.clone(), path.clone());
                move |window: &mut Window, cx: &mut App| {
                    window.set_window_title(&title);
                    crate::theme::sync(window, cx);
                    window.observe_window_appearance(crate::theme::sync).detach();
                    let editor = cx.new(|cx| {
                        // Leaving the window is a change of focus too.
                        cx.observe_window_activation(window, |this: &mut DetachedEditor, window, cx| {
                            if !window.is_window_active() {
                                this.workspace.update(cx, |s, cx| {
                                    if s.settings.save_mode == SaveMode::FocusChange {
                                        s.save_all_edits(cx);
                                    }
                                });
                            }
                        })
                        .detach();
                        DetachedEditor { workspace: workspace.clone(), path: path.clone() }
                    });
                    // Unsaved edits left to ⌘ S are asked about before the window goes.
                    window.on_window_should_close(cx, {
                        let (workspace, path) = (workspace.downgrade(), path.clone());
                        move |window, cx| {
                            let here = window.window_handle();
                            workspace
                                .update(cx, |s, cx| {
                                    if !s.needs_asking(&path) {
                                        return true;
                                    }
                                    s.ask_unsaved(path.clone(), here, move |_, cx| {
                                        cx.defer(move |cx| {
                                            let _ = here.update(cx, |_, window, _| window.remove_window());
                                        });
                                    }, cx);
                                    false
                                })
                                .unwrap_or(true)
                        }
                    });
                    // The window going (closed, or its file moved back to a tab) lets the file go.
                    let (weak, here) = (workspace.downgrade(), window.window_handle());
                    cx.observe_release(&editor, move |_, cx| {
                        let _ = weak.update(cx, |s, cx| s.detached_closed(&path, here, cx));
                    })
                    .detach();
                    cx.new(|cx| Root::new(editor, window, cx))
                }
            };
            let options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                titlebar: Some(TitleBar::title_bar_options()),
                window_min_size: Some(size(px(420.), px(300.))),
                ..Default::default()
            };
            let opened = cx.open_window(options, build);
            workspace.update(cx, |s, cx| {
                match opened {
                    Ok(handle) if s.detached.get(&path) == Some(&None) => {
                        s.detached.insert(path, Some(handle.into()));
                    }
                    // Moved back to a tab before it opened.
                    Ok(handle) => {
                        let _ = handle.update(cx, |_, window, _| window.remove_window());
                    }
                    Err(e) => {
                        eprintln!("couldn't open a window for {}: {e}", path.display());
                        s.detached.remove(&path);
                        s.forget_file(&path, cx);
                    }
                }
                cx.notify();
            });
        });
    }

    /// A detached window has closed. Only its own: the file may already be
    /// in another one, detached again since.
    fn detached_closed(&mut self, path: &Path, window: AnyWindowHandle, cx: &mut Context<Self>) {
        if self.detached.get(path) == Some(&Some(window)) {
            self.detached.remove(path);
            self.forget_file(path, cx);
        }
        if self.popup_window == Some(window) {
            self.popup = None;
            self.popup_window = None;
        }
        if self.pointer_window == Some(window) {
            self.pointer_window = None;
        }
        cx.notify();
    }

    /// Back into a tab beside the chat, closing its window.
    pub(super) fn attach(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        let Some(window) = self.detached.remove(&path) else { return };
        self.let_go_of_edit(&path, cx);
        self.open(TabKind::File(path), cx);
        if let Some(window) = window {
            cx.defer(move |cx| {
                let _ = window.update(cx, |_, window, _| window.remove_window());
            });
        }
        if let Some(main) = self.main_window {
            cx.defer(move |cx| {
                let _ = main.update(cx, |_, window, _| window.activate_window());
            });
        }
    }

    /// What floats over the window `here`: the open menu and the language
    /// server's cards, each in the window it was opened from.
    pub(super) fn window_overlays(&self, here: AnyWindowHandle, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut overlays = Vec::new();
        let pointer = self.pointer_window.or(self.main_window);
        if pointer.is_none_or(|w| w == here)
            && let Some(overlay) = self.lsp_overlay(cx)
        {
            overlays.push(overlay);
        }
        if pointer.is_none_or(|w| w == here)
            && let Some(overlay) = self.blame_overlay(cx)
        {
            overlays.push(overlay);
        }
        if let Some(menu) = self.popup.clone().filter(|_| self.popup_window.is_none_or(|w| w == here)) {
            let reveal = super::bubble::reveal(self.popup_opened);
            overlays.push(
                deferred(
                    anchored()
                        .anchor(self.popup_corner)
                        .position(self.popup_position)
                        .snap_to_window_with_margin(px(8.))
                        .child(super::bubble::bubble(
                            div().opacity(reveal).child(menu),
                            self.popup_from,
                            self.popup_opened,
                            Self::bubble_look(cx),
                            self.popup_settled.clone(),
                        )),
                )
                .with_priority(2)
                .into_any_element(),
            );
        }
        if let Some(closing) = self.popup_closing.as_ref().filter(|c| c.window == here && !c.done()) {
            overlays.push(deferred(closing.element()).with_priority(2).into_any_element());
        }
        overlays
    }

    /// Escape in a detached file: let go of what's picked or marked, a step at a time.
    fn detached_escape(&mut self, cx: &mut Context<Self>) {
        if self.servers.hover.as_ref().is_some_and(|h| h.text.is_some()) {
            self.close_card(cx);
        } else if self.line_selection.is_some() {
            self.line_selection = None;
        } else if !self.code_text.borrow().is_empty() {
            self.code_text.borrow_mut().clear();
        } else if self.symbol.is_some() {
            self.symbol = None;
        }
        cx.notify();
    }
}

impl Render for DetachedEditor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = palette(cx);
        let path = self.path.clone();
        let here = window.window_handle();
        let (body, overlays, focus, relative) = self.workspace.update(cx, |s, cx| {
            s.ensure_editor(&path, window, cx);
            (s.file_view(path.clone(), window, cx), s.window_overlays(here, cx), s.focus.clone(), s.relative(&path))
        });
        if window.focused(cx).is_none() {
            focus.focus(window);
        }
        let ws = self.workspace.clone();
        let act = move |f: fn(&mut Workspace, &mut Window, &mut Context<Workspace>)| {
            let ws = ws.clone();
            move |window: &mut Window, cx: &mut App| ws.update(cx, |s, cx| f(s, window, cx))
        };
        let (go_to, references, add, escape) = (
            act(|s, w, cx| s.go_to_definition(w, cx)),
            act(|s, w, cx| s.find_references(w, cx)),
            act(|s, w, cx| s.add_to_chat(&AddToChat, w, cx)),
            act(|s, _, cx| s.detached_escape(cx)),
        );
        let (copy, moved, attach) = (self.workspace.clone(), self.workspace.clone(), self.workspace.clone());
        let (name, dir) = split_path(&relative);
        col()
            .relative()
            .size_full()
            .bg(rgb(colors.background))
            .text_color(rgb(colors.text))
            .font_family(crate::theme::ui_font())
            .text_size(px(crate::theme::ui_size()))
            .track_focus(&focus)
            .on_action({
                let (ws, path) = (self.workspace.clone(), self.path.clone());
                move |_: &CloseTab, window, cx| {
                    let here = window.window_handle();
                    ws.update(cx, |s, cx| {
                        if s.needs_asking(&path) {
                            s.ask_unsaved(path.clone(), here, move |_, cx| {
                                cx.defer(move |cx| {
                                    let _ = here.update(cx, |_, window, _| window.remove_window());
                                });
                            }, cx);
                        } else {
                            cx.defer(move |cx| {
                                let _ = here.update(cx, |_, window, _| window.remove_window());
                            });
                        }
                    });
                }
            })
            .on_action({
                let (ws, path) = (self.workspace.clone(), self.path.clone());
                move |_: &Save, _, cx| ws.update(cx, |s, cx| s.save_edit(&path, cx))
            })
            .on_action(move |_: &GoToDefinition, window, cx| go_to(window, cx))
            .on_action(move |_: &FindReferences, window, cx| references(window, cx))
            .on_action(move |_: &AddToChat, window, cx| add(window, cx))
            .on_mouse_move(move |_: &MouseMoveEvent, window, cx| {
                let here = window.window_handle();
                moved.update(cx, |s, _| s.pointer_window = Some(here));
            })
            .on_modifiers_changed({
                let ws = self.workspace.clone();
                move |e: &ModifiersChangedEvent, _, cx| ws.update(cx, |s, cx| s.lsp_modifiers(e.modifiers.secondary(), cx))
            })
            .on_key_down(move |e: &KeyDownEvent, window, cx| {
                let key = e.keystroke.key.as_str();
                if key == "c" && e.keystroke.modifiers.secondary() {
                    let text = copy.read(cx).code_text_selected();
                    if let Some(text) = text {
                        cx.write_to_clipboard(ClipboardItem::new_string(text));
                    }
                } else if key == "escape" {
                    escape(window, cx);
                }
            })
            .child(
                TitleBar::new().bg(rgb(colors.chrome)).border_b_1().border_color(rgb(colors.border)).child(
                    row()
                        .w_full()
                        .min_w_0()
                        .pr_2()
                        .gap(px(6.))
                        .text_size(px(crate::theme::scaled_ui(13.)))
                        .child(icon(Glyph::Sparkle).text_color(rgb(colors.blue)))
                        .child(div().font_weight(FontWeight::MEDIUM).child(name.to_string()))
                        .when(!dir.is_empty(), |s| s.child(div().min_w_0().overflow_hidden().text_ellipsis().text_color(rgb(colors.quiet)).child(dir.to_string())))
                        .child(div().flex_1())
                        // A click, not part of the title bar Windows drags by.
                        .child(div().occlude().child(
                            Button::new("attach")
                                .ghost()
                                .xsmall()
                                .label("Move to tab")
                                .tooltip("Show it beside the chat again")
                                .on_click(move |_, _, cx| {
                                    let path = path.clone();
                                    attach.update(cx, |s, cx| s.attach(path, cx));
                                }),
                        )),
                ),
            )
            .child(div().flex_1().min_h_0().child(body))
            .children(overlays)
    }
}
