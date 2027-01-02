//! Where the main window was left, to open there again: its frame is kept in
//! the settings once it's been still a moment, and as the app goes. Nothing is
//! kept of a window in full screen or minimized, so it comes back as it was
//! before that.
use crate::state::{App, MAIN};
use chat_core::settings::WindowPlace;
use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager, Window};

const STILL: Duration = Duration::from_millis(500);
/// How much of the title bar has to be on a screen for the window to be within reach.
const REACH: (f64, f64) = (120., 24.);

/// A screen, or the part of one windows go in, in the units windows are placed in.
#[derive(Clone, Copy, Debug)]
struct Area {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// The window moved or changed size: keep where it ends up. Runs of these are one.
pub fn moved(window: &Window) {
    static WAITING: AtomicBool = AtomicBool::new(false);
    if window.label() != MAIN || WAITING.swap(true, Ordering::Relaxed) {
        return;
    }
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(STILL).await;
        WAITING.store(false, Ordering::Relaxed);
        keep(&window);
    });
}

/// Keep where the main window is now. Written only when it changed.
pub fn keep(window: &Window) {
    if window.label() != MAIN {
        return;
    }
    // Read before the state is locked: the main thread answers, and may be waiting on that lock.
    let Some(mut place) = read(window) else { return };
    let Some(app) = window.try_state::<App>() else { return };
    app.with(|c| {
        let kept = c.settings.window;
        if place.maximized && let Some(kept) = kept {
            // What it goes back to once it's no longer maximized.
            place = WindowPlace { maximized: true, ..kept };
        }
        if kept != Some(place) {
            c.settings.window = Some(place);
            let _ = c.settings.save();
        }
    });
}

fn read(window: &Window) -> Option<WindowPlace> {
    if window.is_fullscreen().ok()? || window.is_minimized().ok()? {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    // A Mac's zoomed window is only a big one: its frame says it all.
    let maximized = cfg!(not(target_os = "macos")) && window.is_maximized().ok()?;
    (size.width > 0. && size.height > 0.).then_some(WindowPlace { x: at.x, y: at.y, width: size.width, height: size.height, maximized })
}

/// Where to open the main window: where it was left, while that's on a screen
/// that's still there, no larger than the screen.
pub fn kept(app: &AppHandle) -> Option<WindowPlace> {
    let place = app.try_state::<App>()?.with(|c| c.settings.window)?;
    let screens: Vec<Area> = app
        .available_monitors()
        .ok()?
        .iter()
        .map(|m| {
            let (at, size) = (m.work_area().position.to_logical::<f64>(m.scale_factor()), m.work_area().size.to_logical::<f64>(m.scale_factor()));
            Area { x: at.x, y: at.y, width: size.width, height: size.height }
        })
        .collect();
    fit(place, &screens)
}

fn fit(place: WindowPlace, screens: &[Area]) -> Option<WindowPlace> {
    // The screen with the most of its title bar.
    let shown = |s: &Area| {
        let across = (place.x + place.width).min(s.x + s.width) - place.x.max(s.x);
        let down = (place.y + 2. * REACH.1).min(s.y + s.height) - place.y.max(s.y);
        (across >= REACH.0 && down >= REACH.1).then_some(across * down)
    };
    let screen = screens.iter().filter_map(|s| Some((shown(s)?, s))).max_by(|a, b| a.0.total_cmp(&b.0))?.1;
    Some(WindowPlace { width: place.width.min(screen.width), height: place.height.min(screen.height), ..place })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Area = Area { x: 0., y: 30., width: 1512., height: 900. };
    const BESIDE: Area = Area { x: 1512., y: -200., width: 2560., height: 1400. };

    fn at(x: f64, y: f64, width: f64, height: f64) -> WindowPlace {
        WindowPlace { x, y, width, height, maximized: false }
    }

    #[test]
    fn a_window_opens_where_it_was_left() {
        for place in [at(40., 60., 1200., 800.), at(1600., -150., 2000., 1200.), at(-900., 60., 1200., 800.)] {
            assert_eq!(fit(place, &[LAPTOP, BESIDE]), Some(place));
        }
    }

    #[test]
    fn one_out_of_reach_opens_as_new() {
        // Its screen was unplugged; only a sliver shows; its title bar is above the screen.
        for place in [at(1600., 0., 1200., 800.), at(1450., 60., 1200., 800.), at(40., -700., 1200., 800.)] {
            assert_eq!(fit(place, &[LAPTOP]), None, "{place:?}");
        }
        assert_eq!(fit(at(0., 30., 1200., 800.), &[]), None);
    }

    #[test]
    fn one_larger_than_its_screen_is_cut_to_it() {
        assert_eq!(fit(at(0., 30., 2400., 1300.), &[LAPTOP]), Some(at(0., 30., 1512., 900.)));
    }
}
