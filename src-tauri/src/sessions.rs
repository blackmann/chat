//! Agent sessions, ported from the GPUI workspace: starting a thread's agent
//! and folding its events into the thread, the message sent from the
//! composer, stopping and retrying turns, answering permissions and
//! questions, handing a thread to another agent, and the model, effort and
//! mode picks, applied live and kept per project and agent.
use crate::{compose::{Draft, Mentions}, state::{Core, LIVE_SESSIONS, MAIN}};
use chat_core::{
    agent::{self, Command, Event, Role, Setting},
    model::{AskOutcome, Block, Guard, Retry, Session, Thread, ThreadState},
    settings::{FollowUpMode, Settings},
    store,
};
use futures::StreamExt;
use std::{collections::HashMap, path::PathBuf};

/// The model and effort among a session's settings, as picks.
pub fn model_and_effort(settings: &[Setting]) -> Vec<(String, String)> {
    settings.iter().filter(|s| matches!(s.role, Role::Model | Role::Effort)).map(|s| (s.id.clone(), s.current.clone())).collect()
}

/// The tag a thread's agent carries, and so whatever it starts: this run of
/// the app, then the thread. See [`agent::THREAD_ENV`].
pub fn thread_tag(thread: usize) -> String {
    format!("{}-{thread}", std::process::id())
}

impl Core {
    // ── Showing threads ─────────────────────────────────────────────────────

    /// A window shows `project`: the thread it showed there last, else the
    /// first listed, else a new one. Says which.
    pub fn open_project(&mut self, window: &str, project: u64) -> Option<usize> {
        let p = self.project_index(project)?;
        let back = self.returns.get(&project).copied().filter(|id| self.projects[p].threads.iter().any(|t| t.id == *id));
        let id = match back {
            Some(id) => id,
            None => match crate::view::thread_order(&self.projects[p].threads, self.settings.thread_sort).first() {
                Some(&i) if !self.projects[p].threads[i].hidden => self.projects[p].threads[i].id,
                _ => self.start_thread(project)?,
            },
        };
        self.show_thread(window, id);
        Some(id)
    }

    /// A window shows a thread: it's read, its saved blocks are read in, and
    /// its agent starts if it has none, so its models and settings are there
    /// before the next message.
    pub fn show_thread(&mut self, window: &str, id: usize) {
        let Some((p, i)) = self.thread_at(id) else { return };
        let project = self.projects[p].id;
        let place = self.windows.entry(window.to_string()).or_default();
        place.project = Some(project);
        place.thread = Some(id);
        self.returns.insert(project, id);
        self.load_blocks_soon(id);
        let t = &mut self.projects[p].threads[i];
        t.unread = false;
        if self.notify {
            chat_core::notify::withdraw(id);
        }
        if t.session.is_none() && t.problem.is_none() {
            self.connect(p, i);
        }
        // Most recently shown goes last.
        if let Some(at) = self.live.iter().position(|l| *l == id) {
            self.live.remove(at);
            self.live.push(id);
        }
        if window == MAIN {
            self.remember_place();
        }
        self.changed(id);
        self.dirty.projects = true;
    }

    /// Read a saved thread's blocks off the lock, if they aren't in yet.
    pub fn load_blocks_soon(&mut self, id: usize) {
        let Some(t) = self.thread(id) else { return };
        let Some(reader) = self.store.as_ref().and_then(|s| s.blocks_reader(t)) else { return };
        if !self.loading.insert(id) {
            return;
        }
        let Some(app) = self.app() else { return };
        app.spawn(move |app| async move {
            let loaded = tokio::task::spawn_blocking(reader).await.ok().flatten();
            app.with(|c| {
                c.loading.remove(&id);
                if let (Some(loaded), Some(t)) = (loaded, c.thread_mut(id)) {
                    store::fill_blocks(t, loaded);
                }
                c.changed(id);
            });
        });
    }

    /// The window's focus came or went. Coming back is seeing what it shows.
    pub fn set_window_active(&mut self, window: &str, active: bool) {
        let place = self.windows.entry(window.to_string()).or_default();
        place.active = active;
        let Some(id) = place.thread.filter(|_| active) else { return };
        if self.notify {
            chat_core::notify::withdraw(id);
        }
        if let Some(t) = self.thread_mut(id)
            && t.unread
        {
            t.unread = false;
            self.changed(id);
            self.save_soon();
        }
    }

    /// A window closed: it shows nothing now.
    pub fn forget_window(&mut self, window: &str) {
        self.windows.remove(window);
    }

    /// A fresh thread at the top of `project`, or the untouched one already
    /// there. Its agent connects once it's shown.
    pub fn start_thread(&mut self, project: u64) -> Option<usize> {
        self.start_thread_beside(project, &[])
    }

    /// As `start_thread`, passing over the untouched threads in `held` (those
    /// windows of their own hold) and any such a window shows: what's typed
    /// in the main window would land there.
    pub fn start_thread_beside(&mut self, project: u64, held: &[usize]) -> Option<usize> {
        let p = self.project_index(project)?;
        let elsewhere: Vec<usize> = self.windows.iter().filter(|(label, _)| label.as_str() != MAIN).filter_map(|(_, w)| w.thread).chain(held.iter().copied()).collect();
        if let Some(blank) = self.projects[p].threads.iter().find(|t| t.is_blank() && !t.hidden && !elsewhere.contains(&t.id)) {
            return Some(blank.id);
        }
        self.fresh_thread(project)
    }

    /// A new thread at the top of `project`, even beside an untouched one:
    /// a window of its own wants one nothing else shows (detached.rs).
    pub fn fresh_thread(&mut self, project: u64) -> Option<usize> {
        let p = self.project_index(project)?;
        self.next_thread += 1;
        let mut thread = Thread::new(self.next_thread, self.starting_agent(p));
        thread.picks = self.starting_picks(p, thread.agent);
        let id = thread.id;
        self.projects[p].threads.insert(0, thread);
        self.changed(id);
        Some(id)
    }

    // ── Connecting ──────────────────────────────────────────────────────────

    /// Start the thread's agent and fold its events into the thread as they arrive.
    pub fn connect(&mut self, project: usize, thread: usize) {
        let Some(app) = self.app() else { return };
        let cwd = self.projects[project].path.clone().unwrap_or_else(Settings::scratch);
        let extra = self.projects[project].folders.clone();
        let roots = self.projects[project].roots();
        let t = &mut self.projects[project].threads[thread];
        let Some(spec) = self.settings.agents.get(t.agent).cloned() else { return };
        let id = t.id;
        // Capture the latest choices before clearing the controls for reconnect.
        t.picks = t.current_picks();
        let tool = chat_core::worktree_tool::socket().map(|s| chat_core::worktree_tool::args(s, t.id, &roots));
        let (commands, mut events, run) = agent::connect(spec, cwd, extra, t.session_id.clone(), t.picks.clone(), tool, Some(thread_tag(id)));
        let driver = self.rt.spawn(run);
        let weak = app.downgrade();
        let listener = self.rt.spawn(async move {
            while let Some(event) = events.next().await {
                let Some(app) = crate::state::App::upgrade(&weak) else { break };
                app.with(|c| c.on_event(id, event));
            }
        });
        t.ready = false;
        t.supports_steering = false;
        t.problem = None;
        if t.state == ThreadState::Failed && t.is_blank() {
            t.state = ThreadState::Idle;
        }
        t.settings.clear();
        t.session = Some(Session { commands, _driver: Guard::abort(driver), _listener: Guard::abort(listener) });
        self.live.retain(|l| *l != id);
        self.live.push(id);
        self.stop_idle_agents();
        self.changed(id);
    }

    /// Keep at most `LIVE_SESSIONS` agents running, stopping the ones shown
    /// longest ago. A thread mid-turn, or one on screen, is never stopped.
    pub fn stop_idle_agents(&mut self) {
        while self.live.len() > LIVE_SESSIONS {
            let victim = self.live.iter().position(|id| !self.showing(*id) && self.thread(*id).is_none_or(|t| !t.is_active()));
            let Some(at) = victim else { break };
            let id = self.live.remove(at);
            if let Some(t) = self.thread_mut(id) {
                if !t.settings.is_empty() {
                    t.picks = t.current_picks();
                }
                // Dropping the session kills the process; nothing is reported back.
                t.session = None;
                t.ready = false;
                t.supports_steering = false;
                t.settings.clear();
                self.changed(id);
            }
        }
    }

    /// Fold one of a thread's agent events into it, and do what it calls for:
    /// marks, notifications, hand-off deliveries and a save.
    pub fn on_event(&mut self, id: usize, event: Event) {
        let seen = self.seen(id);
        let Some((p, i)) = self.thread_at(id) else { return };
        let agent_name = self.agent_name_of(self.projects[p].threads[i].agent);
        let project_name = self.projects[p].name.clone();
        let thread = &mut self.projects[p].threads[i];
        // A connection that fails before it opens usually means the agent isn't installed or signed in.
        let failed_to_open = matches!(&event, Event::Closed(Some(_))) && !thread.ready;
        if let Event::RateLimit(limits) = &event {
            if let Some(store) = &mut self.store {
                store.note_limits(self.settings.agents.get(thread.agent).map_or("", |a| a.name.as_str()), limits);
            }
            let known = self.limits.entry(thread.agent).or_default();
            for limit in limits {
                known.insert(limit.window.clone(), limit.clone());
            }
            self.dirty.limits = true;
        }
        let was_busy = thread.state.busy();
        let was_waiting = thread.state == ThreadState::Waiting;
        let asking = match &event {
            Event::Permission { title, .. } => Some(format!("Needs permission: {title}")),
            Event::Ask { message, questions, .. } => Some(
                Some(message.as_str())
                    .filter(|m| !m.trim().is_empty())
                    .or_else(|| questions.first().and_then(|q| q.prompt.as_deref().or(q.title.as_deref())))
                    .map_or("Has a question for you".into(), |m| format!("Asks: {m}")),
            ),
            _ => None,
        };
        // A fresh session with nothing to put back opens on the agent's own
        // defaults. One that saves picks as its defaults won't keep them, so
        // note them first, for projects that never picked.
        if let Event::Ready { settings, .. } = &event
            && thread.session_id.is_none()
            && thread.picks.is_empty()
            && let Some(spec) = self.settings.agents.get(thread.agent)
            && spec.saves_picks()
            && !self.settings.base_picks.contains_key(&spec.name)
        {
            let base = model_and_effort(settings);
            if !base.is_empty() {
                self.settings.base_picks.insert(spec.name.clone(), base);
                let _ = self.settings.save();
                self.dirty.settings = true;
            }
        }
        thread.apply(event);
        // Kept so the thread can be ranked while its session is stopped.
        if let Some(mode) = thread.settings.iter().find(|s| s.role == Role::Mode) {
            thread.last_mode = Some(mode.current.clone());
        }
        let turn_over = was_busy && !thread.state.busy();
        let needs_person = !was_waiting && thread.state == ThreadState::Waiting;
        // A turn that finishes out of sight waits to be read.
        let ended = was_busy && matches!(thread.state, ThreadState::Done | ThreadState::Failed);
        if ended && !seen {
            thread.unread = true;
        }
        // Out of sight, a finished turn or a question for the user is worth a notification.
        let note = (!seen && self.settings.notifications != Some(false)).then(|| asking.or_else(|| ended.then(|| thread.ending_summary()))).flatten();
        if let Some(body) = note
            && self.notify
        {
            chat_core::notify::post(id, &thread.title, &project_name, &body);
        }
        let thread = &mut self.projects[p].threads[i];
        if failed_to_open && let Some(problem) = &mut thread.problem {
            problem.push_str(&format!("\nCheck that {agent_name} is installed and signed in, then send your message again."));
        }
        if turn_over {
            self.on_turn_end(id);
        }
        // A mission waiting on turns counts this one; an empty mailbox may get one.
        if ended {
            crate::missions::on_turn_end(self);
        }
        if needs_person {
            self.on_needs_person(id);
        }
        self.changed(id);
        self.save_soon();
    }

    // ── Sending ─────────────────────────────────────────────────────────────

    /// Send what the composer holds to the thread: steering the running turn
    /// or queueing a follow-up, as the settings say. Nothing typed on a cut
    /// off or failed thread picks it back up.
    pub fn send(&mut self, id: usize, draft: &Draft) -> Result<(), String> {
        let draft = draft.trimmed();
        let title = draft.render(Mentions::Names);
        let shown = draft.render(Mentions::Chips);
        let text = draft.render(Mentions::Paths);
        let (p, i) = self.thread_at(id).ok_or("No such thread.")?;
        let steer = self.settings.follow_up_mode == FollowUpMode::Steer;
        let thread = &self.projects[p].threads[i];
        // Nothing typed on a cut-off thread: pick it back up.
        let (shown, text) = if text.is_empty() && thread.interrupted() {
            ("Continue".to_string(), "Continue where you left off.".to_string())
        } else {
            (shown, text)
        };
        // Nor on a failed one: try again the way its first button does.
        if text.is_empty()
            && let Some(how) = thread.retries().first().copied()
        {
            self.retry(id, how);
            return Ok(());
        }
        // The app's own commands: what they stand for goes to the agent, what
        // was typed stays in the transcript. An agent's own command of the
        // same name is left to the agent.
        let ours = !thread.commands.iter().any(|(name, _)| name == chat_core::canvas::COMMAND);
        let text = ours.then(|| chat_core::canvas::expand_command(&text)).flatten().unwrap_or(text);
        if text.is_empty() {
            return Ok(());
        }
        if thread.session.is_none() {
            self.connect(p, i);
        }
        let thread = &mut self.projects[p].threads[i];
        if thread.blocks.is_empty() {
            thread.title = title.lines().next().unwrap_or_default().to_string().into();
        }
        let row = thread.stored;
        thread.submit(shown, text, steer);
        if let Some(row) = row {
            self.resume_children(row);
        }
        self.changed(id);
        self.save_soon();
        Ok(())
    }

    /// Go on from a failed turn, reconnecting its agent if it's gone.
    pub fn retry(&mut self, id: usize, how: Retry) {
        let Some((p, i)) = self.thread_at(id) else { return };
        let thread = &self.projects[p].threads[i];
        // A second click lands after the first has started the turn.
        if !thread.retries().contains(&how) {
            return;
        }
        let row = thread.stored;
        if thread.session.is_none() {
            self.connect(p, i);
        }
        self.projects[p].threads[i].retry(how);
        if let Some(row) = row {
            self.resume_children(row);
        }
        self.changed(id);
        self.save_soon();
    }

    /// Stop the running turn; the thread's hand-offs wait for its next message.
    pub fn stop(&mut self, id: usize) {
        let Some(t) = self.thread(id) else { return };
        t.send(Command::Cancel);
        if let Some(row) = t.stored {
            self.pause_children(row);
        }
        self.changed(id);
    }

    /// Answer permission request `request` with the answer of id `answer`,
    /// or dismiss it, if it's still waiting: ids count again in every
    /// session, so an old one may share it.
    pub fn answer(&mut self, id: usize, request: u64, answer: Option<String>) {
        let Some(thread) = self.thread_mut(id) else { return };
        let Some(waiting) = thread.blocks.iter_mut().find_map(|b| match b {
            Block::Permission(p) if p.id == request && p.chosen.is_none() => Some(p),
            _ => None,
        }) else {
            return;
        };
        let chosen = answer.as_ref().and_then(|a| waiting.answers.iter().find(|x| &x.id == a)).map(|a| a.name.clone());
        waiting.chosen = Some(chosen.unwrap_or_else(|| "Dismissed".into()));
        thread.send(Command::Answer { id: request, answer });
        if !thread.awaiting_user() && thread.state == ThreadState::Waiting {
            thread.state = ThreadState::Running;
        }
        self.changed(id);
        self.save_soon();
    }

    /// Pick or unpick one choice of a question the agent asked.
    pub fn ask_pick(&mut self, id: usize, ask: u64, field: &str, value: &str) {
        let Some(thread) = self.thread_mut(id) else { return };
        for block in &mut thread.blocks {
            if let Block::Ask(a) = block
                && a.id == ask
                && a.outcome.is_none()
            {
                a.toggle(field, value);
            }
        }
        self.changed(id);
    }

    /// Send the answers to a set of questions (`typed` holds the text
    /// fields), or with `skip`, decline them. `Err` says what's missing.
    pub fn ask_reply(&mut self, id: usize, ask: u64, typed: &HashMap<String, String>, skip: bool) -> Result<(), String> {
        let thread = self.thread_mut(id).ok_or("No such thread.")?;
        let Some(a) = thread.blocks.iter_mut().find_map(|b| match b {
            Block::Ask(a) if a.id == ask && a.outcome.is_none() => Some(a),
            _ => None,
        }) else {
            return Ok(());
        };
        let replies = if skip { None } else { Some(a.replies(|field| typed.get(field).cloned().unwrap_or_default())?) };
        a.outcome = Some(match &replies {
            Some(replies) => AskOutcome::Answered(a.shown(replies)),
            None => AskOutcome::Skipped,
        });
        thread.send(Command::Reply { id: ask, replies });
        if !thread.awaiting_user() && thread.state == ThreadState::Waiting {
            thread.state = ThreadState::Running;
        }
        self.changed(id);
        self.save_soon();
        Ok(())
    }

    // ── Agents and picks ────────────────────────────────────────────────────

    /// Switch a thread to another agent. A blank thread just changes hands; a
    /// started one is handed off: the new agent opens a fresh session and
    /// gets a digest of the conversation with the next message. Not while a
    /// turn runs, since the old agent is still at work.
    pub fn set_agent(&mut self, id: usize, agent: usize) {
        let Some((p, i)) = self.thread_at(id) else { return };
        if agent >= self.settings.agents.len() {
            return;
        }
        self.settings.agent = agent;
        let name = self.settings.agents[agent].name.clone();
        self.settings.project_agents.insert(self.picks_key(p), name.clone());
        let _ = self.settings.save();
        self.dirty.settings = true;
        let picks = self.starting_picks(p, agent);
        let from = self.agent_name_of(self.projects[p].threads[i].agent);
        let thread = &mut self.projects[p].threads[i];
        if thread.agent == agent || thread.unloaded || thread.is_active() {
            return;
        }
        if thread.blocks.is_empty() {
            thread.agent = agent;
            // The old agent's session and choices mean nothing to the new one:
            // reconnecting would try to resume that session and carry over its
            // model (Claude's "default", which Codex then runs with).
            thread.session_id = None;
            thread.settings.clear();
            thread.picks = picks;
        } else {
            thread.hand_off(agent, &from, &name, picks);
            self.save_soon();
        }
        self.connect(p, i);
        self.changed(id);
    }

    /// Change a session setting (model, effort, mode) on the live session.
    pub fn set_setting(&mut self, id: usize, setting: String, choice: String) {
        let Some((p, i)) = self.thread_at(id) else { return };
        let thread = &mut self.projects[p].threads[i];
        // Show the pick at once; the agent's reply settles what it really is.
        if let Some(s) = thread.settings.iter_mut().find(|s| s.id == setting) {
            s.current = choice.clone();
        }
        thread.send(Command::Set { setting, choice });
        self.remember_picks(p, i);
        self.changed(id);
        self.save_soon();
    }

    /// Where a project's picks are filed in settings.
    pub fn picks_key(&self, project: usize) -> PathBuf {
        PathBuf::from(self.projects[project].key())
    }

    /// The agent a new thread in `project` starts with: the one last picked
    /// there, else the one its latest thread used, else the last picked anywhere.
    pub fn starting_agent(&self, project: usize) -> usize {
        let agents = &self.settings.agents;
        self.settings
            .project_agents
            .get(&self.picks_key(project))
            .and_then(|name| agents.iter().position(|a| &a.name == name))
            .or_else(|| {
                self.projects[project].threads.iter().filter(|t| !t.is_blank() && t.agent < agents.len()).max_by_key(|t| t.active_at.or(t.created_at)).map(|t| t.agent)
            })
            .unwrap_or(self.settings.agent)
    }

    /// The model and effort a new thread in `project` starts on: those last
    /// picked there, else what the agent began on before any pick, if it keeps
    /// picks as its default. Nothing means the agent's own default.
    pub fn starting_picks(&self, project: usize, agent: usize) -> Vec<(String, String)> {
        let Some(name) = self.settings.agents.get(agent).map(|a| &a.name) else { return Vec::new() };
        self.settings.project_picks.get(&self.picks_key(project)).and_then(|by_agent| by_agent.get(name)).or_else(|| self.settings.base_picks.get(name)).cloned().unwrap_or_default()
    }

    /// Note the thread's model and effort as its project's, so the next
    /// thread there starts on them, and only there.
    fn remember_picks(&mut self, p: usize, i: usize) {
        let key = self.picks_key(p);
        let thread = &self.projects[p].threads[i];
        let Some(name) = self.settings.agents.get(thread.agent).map(|a| a.name.clone()) else { return };
        let picks = model_and_effort(&thread.settings);
        if picks.is_empty() {
            return;
        }
        self.settings.project_picks.entry(key).or_default().insert(name, picks);
        let _ = self.settings.save();
        self.dirty.settings = true;
    }

    /// The two sides of one file's change in a thread.
    pub fn change_sides(&self, id: usize, path: &std::path::Path) -> Option<(Option<String>, String)> {
        self.thread(id)?.change_sides(path)
    }
}
