//! Agents' browser and canvas tools (`browser_*`, `canvas_*`) are answered by
//! whatever implements [`Tools`], set on the app's state once the browser tab
//! exists. Until then every call is told the browser isn't ready.
use chat_core::worktree_tool::{Answer, BrowserCall, BrowserReply};

pub trait Tools: Send + Sync + 'static {
    /// Answer `call` from the agent of thread `thread` (in-memory id) on
    /// `answer`, now or later. Called without the state's lock held.
    fn call(&self, app: &crate::state::App, thread: usize, call: BrowserCall, answer: Answer);
}

/// What answers before the browser is built.
pub struct NotReady;

impl Tools for NotReady {
    fn call(&self, _: &crate::state::App, _: usize, _: BrowserCall, answer: Answer) {
        let _ = answer.send(BrowserReply::error("browser not ready"));
    }
}
