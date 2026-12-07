//! The app's side of the thread tools (`thread_tool`): an agent's call to
//! list, read, message, wait on, stop or start threads, answered with JSON.
//! Threads are named by their saved row ids, which outlive a restart; the
//! agent's own thread is the one its tool server was started for.
use super::*;
use crate::agent::Role as SettingRole;
use crate::model::{Block, Sender};
use crate::thread_tool::{READ_MAX_BYTES, ReadView, ThreadCall};
use crate::worktree_tool::{Answer, BrowserReply};
use serde_json::{Value, json};

/// A thread's state, in the words the tools use.
fn status(state: ThreadState) -> &'static str {
    match state {
        ThreadState::Running => "running",
        ThreadState::Waiting => "needs_person",
        ThreadState::Done => "finished",
        ThreadState::Idle => "idle",
        ThreadState::Failed => "failed",
    }
}

fn sender_json(from: &Sender) -> Value {
    match from {
        Sender::Person => json!("person"),
        Sender::Chat => json!("chat"),
        Sender::Thread { id, title } => json!({"threadId": id, "title": title}),
    }
}

/// `text` from character `offset`, cut to `max` characters: the piece, whether
/// more follows, and where the rest starts.
fn piece(text: &str, offset: usize, max: usize) -> (String, bool, Option<usize>) {
    let rest: String = text.chars().skip(offset).collect();
    match rest.char_indices().nth(max) {
        Some((end, _)) => (rest[..end].to_owned(), true, Some(offset + max)),
        None => (rest, false, None),
    }
}

/// Around the first place `needle` (lowercased) shows in `text`, at most 240 characters.
fn snippet(text: &str, needle: &str) -> String {
    let lower = text.to_lowercase();
    let at = lower.find(needle).unwrap_or(0);
    let start = text.char_indices().map(|(i, _)| i).take_while(|i| *i <= at).collect::<Vec<_>>();
    let from = start.len().saturating_sub(80);
    text.chars().skip(from).take(240).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")
}

/// One block as an item of `thread_read`, if the view shows it: its kind,
/// sender and text.
fn item(block: &Block, view: ReadView) -> Option<(&'static str, Value, String)> {
    let activity = view == ReadView::Activity;
    match block {
        Block::User(m) => Some(("user", sender_json(&m.from), m.text.to_string())),
        Block::Text(text) if !text.trim().is_empty() => Some(("assistant", json!("agent"), text.clone())),
        Block::Thought(text) if activity => Some(("thought", json!("agent"), text.clone())),
        Block::Tool(t) if activity => Some(("tool", json!("agent"), format!("{} ({:?})", t.title, t.status))),
        Block::Ask(a) if activity => Some(("question", json!("agent"), a.message.clone())),
        Block::Permission(p) if activity => Some(("permission", json!("agent"), p.title.clone())),
        Block::Notice(n) if activity => Some(("notice", json!("chat"), n.clone())),
        Block::Handoff { from, to, .. } if activity => Some(("handoff", json!("chat"), format!("Handed off from {from} to {to}."))),
        _ => None,
    }
}

impl Workspace {
    /// Answer a thread tool call from the agent of the thread with in-memory id `thread`.
    pub(super) fn on_thread_call(&mut self, thread: usize, call: ThreadCall, answer: Answer, cx: &mut Context<Self>) {
        let Some(caller) = self.thread_at(thread) else {
            let _ = answer.send(BrowserReply::error("The calling thread is gone."));
            return;
        };
        let reply = match call {
            ThreadCall::List { title_contains, statuses, include_children, limit, cursor } => {
                Ok(self.list_for_agent(caller, title_contains, &statuses, include_children, limit, cursor))
            }
            ThreadCall::Search { query, limit } => Ok(self.find_threads(caller, &query, limit)),
            ThreadCall::Read { thread, view, before, after, limit, max_chars_per_item, item, text_offset } => {
                self.read_for_agent(caller, thread, view, before, after, limit, max_chars_per_item, item, text_offset)
            }
            other => return self.on_thread_write(caller, other, answer, cx),
        };
        match reply {
            Ok(Some(value)) => {
                let _ = answer.send(BrowserReply::text(value.to_string()));
            }
            Ok(None) => {}
            Err(why) => {
                let _ = answer.send(BrowserReply::error(why));
            }
        }
    }

    /// Calls that change threads; Tasks after this one fill them in.
    pub(super) fn on_thread_write(&mut self, _caller: (usize, usize), _call: ThreadCall, answer: Answer, _cx: &mut Context<Self>) {
        let _ = answer.send(BrowserReply::error("That thread tool isn't available yet."));
    }

    /// Where the thread with in-memory id `id` is: project and position.
    pub(super) fn thread_at(&self, id: usize) -> Option<(usize, usize)> {
        self.projects.iter().enumerate().find_map(|(p, project)| project.threads.iter().position(|t| t.id == id).map(|i| (p, i)))
    }
    /// Where the thread saved as row `row` is, if it's in `project`.
    pub(super) fn thread_by_row(&self, project: usize, row: i64) -> Option<usize> {
        self.projects.get(project)?.threads.iter().position(|t| t.stored == Some(row))
    }
    /// The saved id agents know a thread by, given one now if it has none.
    pub(super) fn row_id(&mut self, at: (usize, usize)) -> Option<i64> {
        let reserved = match self.projects[at.0].threads[at.1].stored {
            Some(row) => return Some(row),
            None => self.store.as_mut()?.reserve_id(),
        };
        self.projects[at.0].threads[at.1].stored = Some(reserved);
        Some(reserved)
    }
    /// The saved id of the thread with in-memory id `id`.
    pub(super) fn row_id_of(&mut self, id: usize) -> Option<i64> {
        let at = self.thread_at(id)?;
        self.row_id(at)
    }
    /// A thread's permission mode: the live one, or the last it reported.
    pub(super) fn thread_mode(&self, t: &Thread) -> Option<String> {
        t.settings.iter().find(|s| s.role == SettingRole::Mode).map(|s| s.current.clone()).or_else(|| t.last_mode.clone())
    }
    /// A thread as `thread_list` shows it.
    fn thread_json(&mut self, at: (usize, usize)) -> Value {
        let row = self.row_id(at);
        let t = &self.projects[at.0].threads[at.1];
        json!({
            "id": row,
            "title": t.title.to_string(),
            "status": status(t.state),
            "agent": self.settings.agents.get(t.agent).map(|a| a.name.clone()),
            "mode": self.thread_mode(t),
            "parentThreadId": t.parent,
            "queued": t.queued.len(),
        })
    }

    fn list_for_agent(&mut self, caller: (usize, usize), title: Option<String>, statuses: &[String], children: bool, limit: usize, cursor: Option<String>) -> Option<Value> {
        let title = title.map(|t| t.to_lowercase());
        let picked: Vec<usize> = self.projects[caller.0]
            .threads
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.is_blank() || t.id == self.projects[caller.0].threads[caller.1].id)
            .filter(|(_, t)| children || !t.hidden)
            .filter(|(_, t)| title.as_ref().is_none_or(|q| t.title.to_lowercase().contains(q)))
            .filter(|(_, t)| statuses.is_empty() || statuses.iter().any(|s| s == status(t.state)))
            .map(|(i, _)| i)
            .collect();
        let skip: usize = cursor.and_then(|c| c.parse().ok()).unwrap_or(0);
        let total = picked.len();
        let page: Vec<Value> = picked.iter().skip(skip).take(limit).map(|&i| self.thread_json((caller.0, i))).collect();
        let next = (skip + page.len() < total).then(|| (skip + page.len()).to_string());
        Some(json!({"currentThreadId": self.row_id(caller), "threads": page, "nextCursor": next, "total": total}))
    }

    fn find_threads(&mut self, caller: (usize, usize), query: &str, limit: usize) -> Option<Value> {
        let needle = query.to_lowercase();
        let mut matches: Vec<Value> = Vec::new();
        let mut unloaded = Vec::new();
        for i in 0..self.projects[caller.0].threads.len() {
            if matches.len() >= limit {
                break;
            }
            let t = &self.projects[caller.0].threads[i];
            if t.hidden || t.is_blank() {
                continue;
            }
            let title = t.title.to_string();
            let hit = if title.to_lowercase().contains(&needle) {
                Some(("title", snippet(&title, &needle)))
            } else if t.unloaded {
                unloaded.push(i);
                None
            } else {
                t.blocks.iter().rev().find_map(|b| match b {
                    Block::User(m) if m.text.to_lowercase().contains(&needle) => Some(("user", snippet(&m.text, &needle))),
                    Block::Text(text) if text.to_lowercase().contains(&needle) => Some(("assistant", snippet(text, &needle))),
                    _ => None,
                })
            };
            if let Some((source, snippet)) = hit {
                let row = self.row_id((caller.0, i));
                matches.push(json!({"threadId": row, "title": title, "source": source, "snippet": snippet}));
            }
        }
        // Threads put away aren't in memory: their saved text is searched instead.
        if !unloaded.is_empty() && matches.len() < limit && let Some(store) = &self.store {
            let key = store::search_key(&self.projects[caller.0]);
            let rows: Vec<(i64, usize)> = unloaded.iter().filter_map(|&i| self.projects[caller.0].threads[i].stored.map(|r| (r, i))).collect();
            if let Ok(found) = store::search(store.path(), &key, query) {
                for (row, _, text) in found {
                    if matches.len() >= limit {
                        break;
                    }
                    if let Some(&(_, i)) = rows.iter().find(|(r, _)| *r == row)
                        && !matches.iter().any(|m| m["threadId"] == row)
                    {
                        let title = self.projects[caller.0].threads[i].title.to_string();
                        matches.push(json!({"threadId": row, "title": title, "source": "message", "snippet": snippet(&text, &needle)}));
                    }
                }
            }
        }
        Some(json!({"matches": matches}))
    }

    #[allow(clippy::too_many_arguments)]
    fn read_for_agent(
        &mut self,
        caller: (usize, usize),
        row: i64,
        view: ReadView,
        before: Option<i64>,
        after: Option<i64>,
        limit: usize,
        max_chars: usize,
        only: Option<i64>,
        text_offset: Option<usize>,
    ) -> Result<Option<Value>, String> {
        let at = self.thread_by_row(caller.0, row).ok_or_else(|| format!("No thread {row} in this project."))?;
        if let Some(store) = &self.store {
            store.load_blocks(&mut self.projects[caller.0].threads[at]);
        }
        let detail = self.thread_json((caller.0, at));
        let t = &self.projects[caller.0].threads[at];
        if view == ReadView::Brief {
            let agent = self.settings.agents.get(t.agent).map_or("the agent", |a| a.name.as_str());
            let brief: String = crate::model::digest(&t.blocks, &t.plan, agent).chars().take(READ_MAX_BYTES - 2_000).collect();
            return Ok(Some(json!({"thread": detail, "brief": brief})));
        }
        let all: Vec<(i64, &'static str, Value, String)> =
            t.blocks.iter().enumerate().filter_map(|(i, b)| item(b, view).map(|(k, s, text)| (i as i64, k, s, text))).collect();
        let (picked, has_more): (Vec<_>, bool) = if let Some(position) = only {
            (all.into_iter().filter(|(p, ..)| *p == position).collect(), false)
        } else if let Some(after) = after {
            let later: Vec<_> = all.into_iter().filter(|(p, ..)| *p > after).collect();
            let more = later.len() > limit;
            (later.into_iter().take(limit).collect(), more)
        } else {
            let earlier: Vec<_> = all.into_iter().rev().filter(|(p, ..)| before.is_none_or(|b| *p < b)).collect();
            let more = earlier.len() > limit;
            (earlier.into_iter().take(limit).collect(), more)
        };
        let mut items: Vec<Value> = picked
            .iter()
            .map(|(position, kind, sender, text)| {
                let (text, cut, next) = piece(text, text_offset.filter(|_| only.is_some()).unwrap_or(0), max_chars);
                json!({"position": position, "kind": kind, "sender": sender, "text": text, "textTruncated": cut, "nextTextOffset": next})
            })
            .collect();
        let mut has_more = has_more;
        // Kept under the cap: the oldest items on the page go first, then the
        // last one left is cut shorter.
        let size = |items: &Vec<Value>| json!({"thread": detail, "items": items}).to_string().len() + 200;
        while size(&items) > READ_MAX_BYTES && items.len() > 1 {
            items.pop();
            has_more = true;
        }
        if size(&items) > READ_MAX_BYTES && let Some(last) = items.last_mut() {
            let text = last["text"].as_str().unwrap_or_default().to_owned();
            let keep = text.chars().count().saturating_sub(size(&vec![last.clone()]) - READ_MAX_BYTES + 100);
            last["text"] = json!(text.chars().take(keep).collect::<String>());
            last["textTruncated"] = json!(true);
        }
        let edge = items.last().and_then(|i| i["position"].as_i64());
        Ok(Some(json!({
            "thread": detail,
            "items": items,
            "hasMore": has_more,
            "earlierPosition": if after.is_none() { edge } else { None },
            "nextPosition": if after.is_some() { edge } else { None },
        })))
    }
}
