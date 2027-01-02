//! Writing threads to the database, as the GPUI app did: a burst of changes
//! costs one write, planned under the lock and written off it. Writes go
//! through one thread, in order, so a later save can't land before an
//! earlier one.
use crate::state::{Core, MAIN};
use chat_core::store;
use std::{collections::HashSet, sync::{Arc, Mutex}, time::Duration};

type Writer = Arc<Mutex<rusqlite::Connection>>;

pub enum Job {
    Write(Writer, store::Plan),
    /// Answered once every write before it is done.
    Flush(std::sync::mpsc::Sender<()>),
}

/// The thread saves are written on.
pub fn writer() -> std::sync::mpsc::Sender<Job> {
    let (tx, rx) = std::sync::mpsc::channel::<Job>();
    let _ = std::thread::Builder::new().name("store-writer".into()).spawn(move || {
        for job in rx {
            match job {
                Job::Write(writer, plan) => {
                    if let Err(e) = store::write(&writer, &plan) {
                        eprintln!("chat: couldn't save threads: {e}");
                    }
                }
                Job::Flush(done) => {
                    let _ = done.send(());
                }
            }
        }
    });
    tx
}

/// How long after a change threads are written.
const SAVE_DELAY: Duration = Duration::from_millis(800);
const SETTINGS_DELAY: Duration = Duration::from_millis(500);

impl Core {
    /// Write threads to disk shortly; a burst of streamed chunks costs one write.
    pub fn save_soon(&mut self) {
        if std::mem::replace(&mut self.saving, true) {
            return;
        }
        let Some(app) = self.app() else { return };
        app.spawn(|app| async move {
            tokio::time::sleep(SAVE_DELAY).await;
            app.with(|c| {
                c.saving = false;
                if let Some((writer, plan)) = c.save_plan() {
                    let _ = c.writer.send(Job::Write(writer, plan));
                }
            });
        });
    }

    /// What to write now, with the connection to write it on. Threads put
    /// away a while are let go of here, once what they hold is in the plan.
    pub fn save_plan(&mut self) -> Option<(Writer, store::Plan)> {
        let unsaved: Vec<usize> = self.projects.iter().flat_map(|p| &p.threads).filter(|t| t.stored.is_none() && !t.is_blank()).map(|t| t.id).collect();
        let store = self.store.as_mut()?;
        let mut plan = store.plan(&mut self.projects, &self.settings.agents);
        plan.tasks = self.tasks.clone();
        let writer = store.writer();
        self.unload_put_away(&plan.untouched());
        // A new thread has its id from its first save.
        self.remember_place();
        // Rows given out in the plan are news to the views.
        for id in unsaved {
            self.changed(id);
        }
        Some((writer, plan))
    }

    /// Write everything now and wait for it, as the app quits.
    pub fn save_now(&mut self) {
        // Settings waiting on their pause (tabs just changed) are written too.
        if self.settings_saving {
            let _ = self.settings.save();
        }
        if let Some((writer, plan)) = self.save_plan() {
            let _ = self.writer.send(Job::Write(writer, plan));
        }
        let (done, wait) = std::sync::mpsc::channel();
        if self.writer.send(Job::Flush(done)).is_ok() {
            let _ = wait.recv_timeout(Duration::from_secs(10));
        }
    }

    /// Note the project and thread the main window shows, for the next launch
    /// to open on. Written only when it changed.
    pub fn remember_place(&mut self) {
        let Some(place) = self.windows.get(MAIN) else { return };
        let Some(p) = place.project.and_then(|id| self.project_index(id)) else { return };
        let thread = place.thread.and_then(|id| self.thread(id)).and_then(|t| t.stored);
        let place = chat_core::settings::LastOpen { project: self.projects[p].key(), thread };
        if self.settings.last_open.as_ref() != Some(&place) {
            self.settings.last_open = Some(place);
            let _ = self.settings.save();
        }
    }

    /// Write settings shortly, for changes that come in runs (tabs).
    pub fn save_settings_soon(&mut self) {
        self.settings_changed();
        if std::mem::replace(&mut self.settings_saving, true) {
            return;
        }
        let Some(app) = self.app() else { return };
        app.spawn(|app| async move {
            tokio::time::sleep(SETTINGS_DELAY).await;
            app.with(|c| {
                c.settings_saving = false;
                let _ = c.settings.save();
            });
        });
    }

    /// Let go of the blocks of saved threads nobody's looking at: not on
    /// show, not the one a project goes back to, not followed, with no agent
    /// running. Only those with nothing new to write, so a read can't race
    /// the write. They're read back in when next opened.
    fn unload_put_away(&mut self, saved: &HashSet<i64>) {
        let kept: HashSet<usize> =
            self.windows.values().filter_map(|w| w.thread).chain(self.returns.values().copied()).chain(self.watched.keys().copied()).collect();
        for t in self.projects.iter_mut().flat_map(|p| &mut p.threads) {
            if t.stored.is_some_and(|id| saved.contains(&id)) && !t.unloaded && t.session.is_none() && !t.is_active() && !kept.contains(&t.id) {
                t.blocks = Vec::new();
                t.saved = Vec::new();
                t.unloaded = true;
            }
        }
    }
}
