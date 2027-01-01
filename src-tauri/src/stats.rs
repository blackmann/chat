//! The dashboard's numbers (dashboard.rs's loading): every turn and limit
//! reading kept, read off the main thread, and worked out by
//! `chat_core::stats` for the range asked. What's read is kept, so switching
//! ranges doesn't read the database again; opening the dashboard does.
use crate::{saving::Job, state::App};
use chat_core::stats::{History, Range, Stats};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::State;

/// The history read when the dashboard last opened.
static HISTORY: Mutex<Option<Arc<History>>> = Mutex::new(None);

/// `Stats`, with what the view would otherwise have to work out again.
#[derive(Serialize)]
pub struct StatsView {
    #[serde(flatten)]
    pub stats: Stats,
    /// How dark each day on the grid sits, 0–4, as `heat` is ordered.
    pub levels: Vec<u8>,
    pub part_of_day: Option<&'static str>,
    pub late_share: f64,
    pub peak_hour: Option<usize>,
    pub projected: Option<f64>,
}

fn view(history: &History, range: Range) -> StatsView {
    let stats = Stats::compute(history, range, chrono::Local::now());
    StatsView {
        levels: stats.heat.iter().map(|d| stats.level(d)).collect(),
        part_of_day: stats.part_of_day(),
        late_share: stats.late_share(),
        peak_hour: stats.peak_hour(),
        projected: stats.spend.projected(),
        stats,
    }
}

/// The dashboard's numbers over `range`. `reload` reads the database again,
/// once turns finished since the last save are written; otherwise what was
/// read last is worked over again (switching ranges).
#[tauri::command]
pub async fn usage_stats(app: State<'_, App>, range: Range, reload: bool) -> Result<StatsView, String> {
    let kept = HISTORY.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let history = match kept.filter(|_| !reload) {
        Some(history) => history,
        None => {
            // Planned under the lock, written and waited on off it.
            let (db, flushed) = app.with(|c| {
                let db = c.store.as_ref().map(|s| s.path().to_path_buf());
                if let Some((writer, plan)) = c.save_plan() {
                    let _ = c.writer.send(Job::Write(writer, plan));
                }
                let (done, wait) = std::sync::mpsc::channel();
                let flushed = c.writer.send(Job::Flush(done)).is_ok().then_some(wait);
                (db, flushed)
            });
            let Some(db) = db else { return Err("Usage isn't kept: the database couldn't be opened.".into()) };
            let read = tauri::async_runtime::spawn_blocking(move || {
                if let Some(wait) = flushed {
                    let _ = wait.recv_timeout(std::time::Duration::from_secs(10));
                }
                chat_core::store::history(&db)
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| format!("Couldn't read usage: {e}"))?;
            let read = Arc::new(read);
            *HISTORY.lock().unwrap_or_else(|e| e.into_inner()) = Some(read.clone());
            read
        }
    };
    tauri::async_runtime::spawn_blocking(move || view(&history, range)).await.map_err(|e| e.to_string())
}
