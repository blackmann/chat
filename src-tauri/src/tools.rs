//! Agents' calls to Chat's own tools, over the local socket their tool server
//! talks to (`worktree_tool`): titles and worktrees are noted, thread tools
//! answered from the state, and browser calls passed to the browser.
use crate::state::{App, Core};
use chat_core::worktree_tool::{self, Answer, BrowserReply, Message, Report};

/// Take reports from agents' tools as they come. Failing to listen leaves
/// the tools out of new sessions and nothing else.
pub fn listen(app: &App) {
    let weak = app.downgrade();
    let listening = worktree_tool::listen(move |message, answer| {
        let Some(app) = App::upgrade(&weak) else {
            if let Some(answer) = answer {
                let _ = answer.send(BrowserReply::error("Chat is closing."));
            }
            return;
        };
        on_message(&app, message, answer);
    });
    if let Err(e) = listening {
        eprintln!("chat: can't listen for agents' tools: {e}");
    }
}

/// Handle one tool call. Browser calls go out without the state's lock, so
/// the browser can take it.
pub fn on_message(app: &App, message: Message, answer: Option<Answer>) {
    match message {
        Message::Worktree(report) => {
            let said = serde_json::json!({ "thread": report.thread, "folder": report.folder });
            app.with(|c| c.on_worktree(report));
            // The agent's word is newer than a checkout picked before it (src/git/place.ts drops the pick).
            app.0.emit.emit(crate::emit::WORKTREE_REPORTED, said);
        }
        Message::Title { thread, title } => app.with(|c| c.on_title(thread, title)),
        Message::Browser { thread, call } => {
            let Some(answer) = answer else { return };
            let tools = app.0.browser.read().unwrap_or_else(|e| e.into_inner()).clone();
            tools.call(app, thread, call, answer);
        }
        Message::Threads { thread, call } => {
            let Some(answer) = answer else { return };
            app.with(|c| c.on_thread_call(thread, call, answer));
        }
    }
}

impl Core {
    /// A thread's agent says which worktree it works in for a project folder.
    pub fn on_worktree(&mut self, report: Report) {
        let Some(thread) = self.thread_mut(report.thread) else { return };
        match report.worktree {
            Some(tree) => thread.worktrees.insert(report.folder.clone(), tree),
            None => thread.worktrees.remove(&report.folder),
        };
        self.changed(report.thread);
        self.save_soon();
    }

    /// A thread's agent renamed it.
    pub fn on_title(&mut self, id: usize, title: String) {
        let Some(thread) = self.thread_mut(id) else { return };
        thread.title = title.into();
        self.changed(id);
        self.save_soon();
    }
}
