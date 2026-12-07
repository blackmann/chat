//! The app's side of the thread tools (`thread_tool`): an agent's call to
//! list, read, message, wait on, stop or start threads, answered with JSON.
use super::*;
use crate::thread_tool::ThreadCall;
use crate::worktree_tool::{Answer, BrowserReply};

impl Workspace {
    /// Answer a thread tool call from the agent of the thread with in-memory id `thread`.
    pub(super) fn on_thread_call(&mut self, _thread: usize, _call: ThreadCall, answer: Answer, _cx: &mut Context<Self>) {
        let _ = answer.send(BrowserReply::error("Thread tools aren't available in this build yet."));
    }
}
