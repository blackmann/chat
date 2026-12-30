//! The project rail stays put while the two lists fold independently.
use super::*;
use gpui_base::{HandleEdge, ResizeHandleRenderer, ResizeHandleState, Transition, resize_handle, transition};
use ui::RAIL;

#[derive(Clone, Copy, PartialEq)]
enum Edge {
    Threads,
    Inspector,
}

impl Render for Edge {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

/// Where the title bar's content starts: clear of macOS's window buttons.
pub(super) const TITLE_PADDING: f32 = if cfg!(target_os = "macos") { 80. } else { 12. };
/// The minimize, maximize and close buttons other systems get at the title bar's end.
pub(super) const WINDOW_BUTTONS: f32 = if cfg!(target_os = "macos") { 0. } else { 102. };
/// The least room the title bar's controls need on either side of the title.
const CONTROLS: [f32; 2] = [100., 118.];
/// The gap between the workspace and the window's edge once the inspector folds.
pub(super) const RIM: f32 = 6.;
pub(super) const CURVE: f32 = 16.;

pub(super) struct Layout {
    /// Where the messages' text starts, whichever tab shows.
    column: f32,
    /// From 0 to 1 as the title turns into a row of tabs.
    pub tabbed: f32,
    rim: f32,
    /// The window's width.
    pub width: f32,
    pub left: f32,
    pub right: f32,
    pub inset_left: f32,
    pub inset_right: f32,
    widths: [f32; 2],
    progress: [f32; 2],
}

pub(super) fn fold(id: &'static str, open: bool, window: &mut Window, cx: &mut App) -> f32 {
    let duration = Duration::from_millis(if open { 355 } else { 310 });
    transition(id, if open { 1. } else { 0. }, Transition::new(duration).ease(|t| 1. - (1. - t).powi(4)), window, cx)
}

impl Layout {
    fn new(width: f32, widths: [f32; 2], progress: [f32; 2], chat: bool) -> Self {
        // Keep at least 420px for the editor. Preserve both preferred widths
        // so they return when a narrow window grows again.
        let space = width - RAIL;
        let available = (space - 420.).max(440.);
        let excess = (widths[0] + widths[1] - available).max(0.);
        let flex = (widths[0] + widths[1] - 440.).max(1.);
        let left = widths[0] - excess * (widths[0] - 200.) / flex;
        let right = widths[1] - excess * (widths[1] - 240.) / flex;
        // Keep messages and the composer aligned as the frame grows. On
        // smaller windows give the conversation room before adding margins.
        let reading = ((space - 620.) / (left + right)).clamp(0., 1.);
        let rim = RIM * (1. - progress[1]);
        let inset_left = left * (1. - progress[0]) * reading;
        let inset_right = (right * (1. - progress[1]) * reading - rim).max(0.);
        let start = RAIL + left * progress[0] + inset_left;
        let room = width - right * progress[1] - rim - inset_right - start;
        Self {
            column: start + ((room - chat::COLUMN) / 2.).max(0.) + 20.,
            tabbed: 0.,
            rim,
            width,
            left: left * progress[0],
            right: right * progress[1],
            inset_left: if chat { inset_left } else { 0. },
            inset_right: if chat { inset_right } else { 0. },
            widths: [left, right],
            progress,
        }
    }

    /// How wide the title bar's controls are, before and after the title.
    pub fn controls(&self) -> [f32; 2] {
        [
            (RAIL + self.left - TITLE_PADDING).max(CONTROLS[0]),
            (self.right + self.rim - WINDOW_BUTTONS).max(CONTROLS[1]),
        ]
    }

    /// How far the workspace reaches past the title on each side, under the controls.
    fn steps(&self) -> [f32; 2] {
        [
            (TITLE_PADDING + CONTROLS[0] - RAIL - self.left).max(0.),
            (CONTROLS[1] + WINDOW_BUTTONS - self.right - self.rim).max(0.),
        ]
    }

    /// The radius of the curves joining title and workspace on each side. Two
    /// share each step, one turning in and one out, so they grow from nothing
    /// as a panel folds.
    pub fn curves(&self) -> [f32; 2] {
        self.steps().map(|step| (step / 2.).min(CURVE))
    }

    /// The space before the title. On its own it starts where the messages
    /// do, so folding a panel moves neither; tabs start at the edge, for room.
    pub fn title_inset(&self) -> f32 {
        let aligned = (self.column - TITLE_PADDING - self.controls()[0]).max(16.);
        aligned + (16. - aligned) * self.tabbed
    }
}

/// A resize handle's look: nothing until the pointer reaches it, then a line.
fn edge_line() -> ResizeHandleRenderer {
    Rc::new(|handle, _, cx| {
        let colors = palette(cx);
        Some(
            div()
                .flex_none()
                .w(px(1.))
                .h_full()
                .when(handle.state() != ResizeHandleState::Idle, |s| s.bg(rgb(if handle.is_active() { colors.quiet } else { colors.border })))
                .into_any_element(),
        )
    })
}

impl Workspace {
    pub(super) fn layout(&self, window: &mut Window, cx: &mut Context<Self>) -> Layout {
        let width = f32::from(window.viewport_size().width);
        let threads = fold("threads-fold", self.threads_open, window, cx);
        let inspector = fold("inspector-fold", self.side_open, window, cx);
        let mut layout = Layout::new(width, self.panel_widths, [threads, inspector], self.tabs[self.active].kind == TabKind::Chat);
        layout.tabbed = fold("title-tabs", self.tabs.len() > 1, window, cx);
        layout
    }

    pub(super) fn workspace_body(&self, layout: &Layout, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let colors = palette(cx);
        let panel = |edge: Edge, cx: &mut Context<Self>| {
            let left = edge == Edge::Threads;
            let index = if left { 0 } else { 1 };
            let amount = layout.progress[index];
            let width = layout.widths[index];
            let offset = px(-23. * (1. - amount));
            let (id, seam) = if left { ("threads-edge", HandleEdge::Trailing) } else { ("inspector-edge", HandleEdge::Leading) };
            div()
                .relative()
                .h_full()
                .flex_shrink_0()
                .w(px(width * amount))
                .overflow_hidden()
                .child(
                    div()
                        .absolute()
                        .top_0()
                        .h_full()
                        .w(px(width))
                        .map(|s| if left { s.left(offset) } else { s.right(offset) })
                        .opacity(amount)
                        .child(if left { self.threads_view(cx) } else { self.side_view(cx) }),
                )
                .when(amount == 1., |s| {
                    s.on_drag_move(cx.listener(move |s, e: &DragMoveEvent<Edge>, _, cx| {
                        if *e.drag(cx) != edge {
                            return;
                        }
                        let x = e.event.position.x;
                        let width = if left { x - e.bounds.left() } else { e.bounds.right() - x };
                        let (min, max) = if left { (200., 400.) } else { (240., 480.) };
                        s.panel_widths[index] = f32::from(width).clamp(min, max);
                        cx.notify();
                    }))
                    .child(resize_handle(id, Axis::Horizontal).with_appearance(edge_line()).inside(seam).on_drag(edge, |e, _, _, cx| cx.new(|_| *e)))
                })
        };
        let [curve_left, curve_right] = layout.curves();
        let center = div()
            .relative()
            .flex_1()
            .min_w_0()
            .h_full()
            .rounded_b(px(CURVE))
            .rounded_tl(px(curve_left))
            .rounded_tr(px(curve_right))
            .mr(px(layout.rim))
            .overflow_hidden()
            .bg(rgb(colors.background))
            .pl(px(layout.inset_left))
            .pr(px(layout.inset_right))
            .child(self.content(window, cx))
            // A tab that paints its own ground, as the terminal or a picture
            // does, isn't cut to the corners: clipping is square. So what lies
            // outside each corner's curve is painted over, in the chrome's color.
            .children([(curve_left, true, true), (curve_right, true, false), (CURVE, false, true), (CURVE, false, false)].into_iter().filter(|c| c.0 > 0.).map(|(curve, top, left)| {
                let chrome = colors.chrome;
                canvas(
                    |_, _, _| {},
                    move |b, _, window, _| {
                        let r = px(curve);
                        let corner = point(if left { b.left() } else { b.right() }, if top { b.top() } else { b.bottom() });
                        let along = point(corner.x + if left { r } else { -r }, corner.y);
                        let down = point(corner.x, corner.y + if top { r } else { -r });
                        let mut path = PathBuilder::fill();
                        path.move_to(corner);
                        path.line_to(along);
                        path.arc_to(point(r, r), px(0.), false, top != left, down);
                        path.close();
                        if let Ok(path) = path.build() {
                            window.paint_path(path, rgb(chrome));
                        }
                    },
                )
                .absolute()
                .size(px(curve))
                .map(|s| if top { s.top_0() } else { s.bottom_0() })
                .map(|s| if left { s.left_0() } else { s.right_0() })
            }));
        ui::row()
            .size_full()
            .pb(px(RIM))
            .when(layout.left > 0., |s| s.child(panel(Edge::Threads, cx)))
            .child(center)
            .when(layout.right > 0., |s| s.child(panel(Edge::Inspector, cx)))
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::Layout;
    #[test]
    fn only_chat_keeps_the_reading_column_when_panels_fold() {
        let open = Layout::new(1440., [260., 288.], [1., 1.], true);
        for progress in [[0., 1.], [0.5, 0.25], [0., 0.]] {
            let chat = Layout::new(1440., open.widths, progress, true);
            assert_eq!(chat.left + chat.inset_left, open.left);
            assert_eq!(chat.right + chat.rim + chat.inset_right, open.right);
            let editor = Layout::new(1440., open.widths, progress, false);
            assert_eq!((editor.inset_left, editor.inset_right), (0., 0.));
        }
    }

    #[test]
    fn large_sidebars_leave_room_for_the_editor_at_minimum_window_size() {
        let narrow = Layout::new(980., [400., 480.], [1., 1.], false);
        assert!(narrow.left >= 200. && narrow.right >= 240.);
        assert!((narrow.left + narrow.right - 508.).abs() < 0.01);
    }

    #[test]
    fn the_title_stays_over_the_messages_when_panels_fold() {
        for width in [1312., 1440., 2200.] {
            let start = |progress| {
                let l = Layout::new(width, [260., 288.], progress, true);
                super::TITLE_PADDING + l.controls()[0] + l.title_inset()
            };
            for progress in [[0., 1.], [0.5, 0.25], [1., 0.], [0., 0.]] {
                assert!((start(progress) - start([1., 1.])).abs() < 0.01, "{width} {progress:?}");
            }
        }
    }

    #[test]
    fn curves_grow_from_nothing_as_panels_fold() {
        let curves = |progress| Layout::new(1440., [260., 288.], progress, true).curves();
        assert_eq!(curves([1., 1.]), [0., 0.]);
        assert_eq!(curves([0., 0.]), [super::CURVE; 2]);
        let mut last = [0., 0.];
        for i in (0..=100).rev() {
            let now = curves([i as f32 / 100.; 2]);
            assert!(now[0] >= last[0] && now[1] >= last[1] && now[0] - last[0] < 3. && now[1] - last[1] < 3.);
            last = now;
        }
    }
}
