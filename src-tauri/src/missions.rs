//! Missions (the rail's mail icon, workspace/missions.rs): the mailbox and
//! its streak, kept beside the app's state and saved as they change. They
//! belong to the app, not a thread, and move on as agents' turns end
//! (`on_turn_end`) and, while a PIN is on show, with the clock.
//!
//! The interface mirrors the mailbox from the `missions` event; the card's
//! own state (digits typed, the shake) is the interface's.
use crate::state::{App, Core};
use chat_core::{
    missions::{Mission, Missions},
    model::now_ms,
    store,
};
use serde::Serialize;
use std::sync::Mutex;
use tauri::State;

pub const EVENT: &str = "missions";

/// Loaded from the store the first time it's asked for. Taken only under
/// the app's lock, so the two are always taken in that order.
static MAILBOX: Mutex<Option<Missions>> = Mutex::new(None);

#[derive(Clone, Serialize)]
pub struct MissionsView {
    /// Missions are offered (the `missions` setting).
    pub on: bool,
    pub active: Option<Mission>,
    pub streak: u32,
}

fn with<R>(c: &Core, f: impl FnOnce(&mut Missions) -> R) -> R {
    let mut mailbox = MAILBOX.lock().unwrap_or_else(|e| e.into_inner());
    let missions = mailbox.get_or_insert_with(|| Missions::from_saved(c.store.as_ref().map(|s| s.load_missions()).unwrap_or_default()));
    f(missions)
}

fn on(c: &Core) -> bool {
    c.settings.missions != Some(false)
}

fn view(c: &Core) -> MissionsView {
    with(c, |m| MissionsView { on: on(c), active: m.active.clone(), streak: m.streak })
}

/// Write the active mission as it stands, off the caller's thread.
fn save(c: &Core) {
    let (Some(store), Some(mission)) = (&c.store, with(c, |m| m.active.clone())) else { return };
    let writer = store.writer();
    std::thread::spawn(move || {
        if let Err(e) = store::write_mission(&writer, &mission) {
            eprintln!("chat: couldn't save a mission: {e}");
        }
    });
}

/// Tell every window, once the lock is let go.
fn push(c: &Core) {
    let Some(app) = c.app() else { return };
    let payload = serde_json::to_value(view(c)).unwrap_or_default();
    app.spawn(move |app| async move { app.0.emit.emit(EVENT, payload) });
}

/// A turn ended somewhere (Done or Failed, not merely stopped being busy):
/// a mission waiting on turns counts it, and an empty mailbox may get one.
/// Called from `Core::on_event` in sessions.rs.
pub fn on_turn_end(c: &mut Core) {
    if !on(c) {
        return;
    }
    if with(c, |m| m.turn_ended(now_ms())) {
        save(c);
        push(c);
    }
}

/// Hide the PIN when its time on show is up. Timers can wake a little
/// early, so it checks the clock and waits again if so.
fn hide_on_time(app: &App) {
    app.spawn(|app| async move {
        loop {
            let Some(deadline) = app.with(|c| with(c, |m| m.active.as_ref().and_then(Mission::deadline))) else { return };
            let wait = (deadline - now_ms()).clamp(10, 60_000) as u64;
            tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
            let hid = app.with(|c| {
                let hid = with(c, |m| m.active.as_mut().is_some_and(|m| m.tick(now_ms())));
                if hid {
                    save(c);
                    push(c);
                }
                hid
            });
            if hid {
                return;
            }
        }
    });
}

#[tauri::command]
pub fn missions_state(app: State<'_, App>) -> MissionsView {
    app.with(|c| view(c))
}

/// Accept the offered mission: its digits roll in over `roll_ms`, then each
/// has its time on show.
#[tauri::command]
pub fn mission_accept(app: State<'_, App>, roll_ms: i64) -> MissionsView {
    let accepted = app.with(|c| {
        let accepted = with(c, |m| m.active.as_mut().is_some_and(|m| m.accept(now_ms(), roll_ms)));
        if accepted {
            save(c);
            push(c);
        }
        accepted
    });
    if accepted {
        hide_on_time(&app);
    }
    app.with(|c| view(c))
}

/// Check a full answer: true when right, false when wrong, null when it
/// wasn't one to check (not recalling, or the wrong length).
#[tauri::command]
pub fn mission_submit(app: State<'_, App>, answer: String) -> Option<bool> {
    app.with(|c| {
        let right = with(c, |m| m.submit(&answer, now_ms()))?;
        save(c);
        push(c);
        Some(right)
    })
}

/// The card was put away: a finished mission goes with it, emptying the mailbox.
#[tauri::command]
pub fn mission_put_away(app: State<'_, App>) {
    app.with(|c| {
        if with(c, |m| m.put_away()) {
            push(c);
        }
    });
}
