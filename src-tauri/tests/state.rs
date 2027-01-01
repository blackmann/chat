//! The backend driven as the interface drives it, without a window: a project
//! with the stand-in agent (`scripts/mock-agent.py`), a thread and its turns,
//! permissions, stopping, the thread tools over the real socket, a hand-off
//! and back, and everything read back from the database by a second app.
//! One test, as the tool socket and the settings folder are the process's.
use chat_lib::{
    compose::Draft,
    emit::Emit,
    state::{App, Options},
};
use chat_core::{
    model::{Block, Sender, ThreadState},
    task::{Delivery, TaskStatus},
    thread_tool::{Delegate, ReadView, SendMode, ThreadCall},
    worktree_tool::{BrowserCall, BrowserReply, Message},
};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// What would have gone to the windows.
#[derive(Default)]
struct Collect(Mutex<Vec<(String, Value)>>);
impl Emit for Collect {
    fn emit(&self, event: &str, payload: Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
    fn emit_to(&self, _: &str, event: &str, payload: Value) {
        self.emit(event, payload)
    }
}
impl Collect {
    fn named(&self, event: &str) -> Vec<Value> {
        self.0.lock().unwrap().iter().filter(|(e, _)| e == event).map(|(_, p)| p.clone()).collect()
    }
}

/// A project folder and a settings folder that runs the stand-in agent.
fn fixture() -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!("chat-tauri-state-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let project = base.join("demo");
    std::fs::create_dir_all(project.join("src")).unwrap();
    let project = dunce::canonicalize(&project).unwrap();
    std::fs::write(project.join("src/main.rs"), "fn main() {\n    println!(\"hello\");\n}\n").unwrap();
    let config = base.join("config");
    std::fs::create_dir_all(&config).unwrap();
    let mock = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-agent.py");
    let settings = serde_json::json!({
        "projects": [project],
        "agents": [{ "name": "Mock", "command": if cfg!(windows) { "python" } else { "python3" }, "args": [mock] }],
    });
    std::fs::write(config.join("settings.json"), settings.to_string()).unwrap();
    (project, config)
}

fn wait(what: &str, secs: u64, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(secs), "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(40));
    }
}

fn state(app: &App, id: usize) -> ThreadState {
    app.with(|c| c.thread(id).unwrap().state)
}

fn has_text(app: &App, id: usize, needle: &str) -> bool {
    app.with(|c| c.thread(id).unwrap().blocks.iter().any(|b| matches!(b, Block::Text(t) if t.contains(needle))))
}

/// Answer the thread's waiting permission with `answer`.
fn allow(app: &App, id: usize, answer: &str) {
    wait("a permission request", 20, || state(app, id) == ThreadState::Waiting);
    let request = app.with(|c| {
        c.thread(id).unwrap().blocks.iter().find_map(|b| match b {
            Block::Permission(p) if p.chosen.is_none() => Some(p.id),
            _ => None,
        })
    });
    app.with(|c| c.answer(id, request.expect("a permission waiting"), Some(answer.into())));
}

/// A tool call as an agent's tool server sends it, over the app's socket.
fn call(message: &Message) -> (bool, Value) {
    let socket = chat_core::worktree_tool::socket().expect("the app listens");
    let mut stream = chat_core::local_socket::connect(socket).unwrap();
    writeln!(stream, "{}", serde_json::to_string(message).unwrap()).unwrap();
    let mut line = String::new();
    BufReader::new(&stream).read_line(&mut line).unwrap();
    let reply: BrowserReply = serde_json::from_str(&line).unwrap();
    (!reply.error, serde_json::from_str(&reply.text).unwrap_or(Value::String(reply.text)))
}

fn row(app: &App, id: usize) -> i64 {
    app.with(|c| c.row_id_of(id)).expect("a saved id")
}

#[test]
fn threads_run_persist_and_answer_tools() {
    let (project, config) = fixture();
    // SAFETY: the only test in this process, set before anything reads it.
    unsafe { std::env::set_var("CHAT_CONFIG_DIR", &config) };
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    let events = Arc::new(Collect::default());
    let app = App::new(events.clone(), rt.handle().clone(), Options { listen: true, notify: false });

    // ── Opening: the project on the rail, a new thread in it ───────────────
    let boot = app.with(|c| c.bootstrap("main"));
    assert_eq!(boot.projects.len(), 2, "chats and the project");
    assert_eq!(boot.projects[1].path.as_deref(), Some(project.as_path()));
    assert!(boot.tools, "agents are offered the tools");
    let place = boot.place.expect("a place to open");
    assert_eq!(place.project, boot.projects[1].id);
    let a = place.thread;
    app.with(|c| c.set_window_active("main", true));
    let snapshot = chat_lib::commands::watch(&app, a).unwrap();
    assert!(snapshot.blocks.is_empty() && snapshot.meta.agent_name == "Mock");
    wait("the session to open", 20, || app.with(|c| c.thread(a).unwrap().ready));
    let settings = app.with(|c| c.thread(a).unwrap().settings.clone());
    assert!(settings.iter().any(|s| s.id == "model"), "the agent's settings arrive");

    // ── A turn: streamed text, a permission, the end ───────────────────────
    app.with(|c| c.send(a, &Draft::plain("hello there"))).unwrap();
    allow(&app, a, "yes");
    wait("the turn to finish", 30, || state(&app, a) == ThreadState::Done);
    assert!(has_text(&app, a, "You said: hello there"));
    app.with(|c| {
        let t = c.thread(a).unwrap();
        assert_eq!(t.title.as_ref(), "hello there", "titled by the first message");
        assert!(t.blocks.iter().any(|b| matches!(b, Block::Permission(p) if p.chosen.as_deref() == Some("Allow"))));
        assert!(matches!(t.blocks.last(), Some(Block::TurnEnded { .. })));
        assert!(!t.unread, "seen as it finished");
    });
    app.flush();
    let patches = events.named(&format!("thread:{a}"));
    assert!(
        patches.iter().flat_map(|p| p["blocks"].as_array().cloned().unwrap_or_default()).any(|b| b["block"]["Text"].as_str().is_some_and(|t| t.contains("You said"))),
        "streamed text goes out as patches"
    );
    assert!(patches.iter().any(|p| p["meta"]["state"] == "Done"));
    assert!(events.named(&format!("threads:{}", place.project)).iter().any(|l| l["threads"][0]["title"] == "hello there"));
    assert!(!events.named("projects").is_empty() && !events.named("working").is_empty());

    // A pick applies live and is kept for the project's next thread.
    app.with(|c| c.set_setting(a, "model".into(), "small".into()));
    wait("the pick to settle", 10, || app.with(|c| c.thread(a).unwrap().settings.iter().any(|s| s.id == "model" && s.current == "small")));
    assert!(app.with(|c| c.settings.project_picks.values().any(|by| by.get("Mock").is_some_and(|p| p.contains(&("model".into(), "small".into()))))));

    // ── Stopping: the turn is cut off, and can be continued ────────────────
    app.with(|c| c.send(a, &Draft::plain("explain the tabs"))).unwrap();
    wait("the essay to start", 20, || has_text(&app, a, "tab strip"));
    app.with(|c| c.stop(a));
    wait("the stop", 20, || state(&app, a) == ThreadState::Idle);
    assert!(app.with(|c| c.thread(a).unwrap().interrupted()));

    // ── A second thread, answered ──────────────────────────────────────────
    let b = app.with(|c| c.start_thread(place.project)).unwrap();
    assert_ne!(a, b);
    app.with(|c| c.send(b, &Draft::plain("first message for b"))).unwrap();
    allow(&app, b, "yes");
    wait("b's turn", 30, || state(&app, b) == ThreadState::Done);
    app.with(|c| c.save_now());
    let (a_row, b_row) = (row(&app, a), row(&app, b));

    // ── Thread tools over the socket, from a thread mid-turn ──────────────
    app.with(|c| c.send(a, &Draft::plain("make a change"))).unwrap();
    wait("a to wait on its permission", 30, || state(&app, a) == ThreadState::Waiting);
    let list = ThreadCall::List { title_contains: None, statuses: Vec::new(), include_children: false, limit: 10, cursor: None };
    let (ok, listed) = call(&Message::Threads { thread: a, call: list });
    assert!(ok, "{listed}");
    assert_eq!(listed["currentThreadId"], a_row);
    assert!(listed["threads"].as_array().unwrap().iter().any(|t| t["id"] == b_row && t["title"] == "first message for b"));

    let read = ThreadCall::Read { thread: b_row, view: ReadView::Messages, before: None, after: None, limit: 10, max_chars_per_item: 500, item: None, text_offset: None };
    let (ok, items) = call(&Message::Threads { thread: a, call: read });
    assert!(ok, "{items}");
    assert!(items["items"].as_array().unwrap().iter().any(|i| i["kind"] == "user" && i["text"] == "first message for b"));

    let (ok, sent) = call(&Message::Threads { thread: a, call: ThreadCall::Send { thread: b_row, message: "hi from a".into(), mode: SendMode::Auto } });
    assert!(ok, "{sent}");
    assert_eq!(sent["delivery"], "started");
    allow(&app, b, "yes");
    wait("b's answer to a", 30, || state(&app, b) == ThreadState::Done);
    assert!(app.with(|c| c.thread(b).unwrap().blocks.iter().any(|b| matches!(b, Block::User(m) if m.text.as_ref() == "hi from a" && m.from == Sender::Thread { id: a_row, title: "hello there".into() }))));

    let (ok, waited) = call(&Message::Threads { thread: a, call: ThreadCall::Wait { thread: b_row, timeout_ms: 1_000 } });
    assert!(ok && waited["status"] == "finished" && waited["timedOut"] == false, "{waited}");

    // ── A hand-off: the child works, its result comes back to the parent ──
    let delegate = Delegate { task: "review the parser".into(), timeout_ms: 30_000, ..Default::default() };
    let (ok, handed) = call(&Message::Threads { thread: a, call: ThreadCall::Delegate(delegate) });
    assert!(ok, "{handed}");
    assert_eq!(handed["status"], "running");
    assert!(handed["next"].is_string());
    let task = handed["taskId"].as_i64().unwrap();
    let child_row = handed["childThreadId"].as_i64().unwrap();
    let child = app.with(|c| c.thread_place(child_row)).expect("the child thread").thread;
    assert!(app.with(|c| c.thread(child).unwrap().hidden), "a hand-off's child stays out of the list");
    allow(&app, child, "yes");
    wait("the task to complete", 30, || app.with(|c| c.tasks.iter().any(|t| t.id == task && t.status == TaskStatus::Completed)));
    // The parent is mid-turn and its agent steerable: the result is steered in.
    wait("the result to reach the parent", 20, || {
        app.with(|c| c.thread(a).unwrap().blocks.iter().any(|b| matches!(b, Block::User(m) if m.from == Sender::Chat && m.text.starts_with(&format!("Delegated task {task}")))))
    });
    let (ok, status) = call(&Message::Threads { thread: a, call: ThreadCall::TaskStatus { task } });
    assert!(ok && status["status"] == "completed" && status["summary"].is_string(), "{status}");
    allow(&app, a, "yes");
    wait("a's turn", 30, || state(&app, a) == ThreadState::Done);

    // Browser calls go to the browser, which isn't built yet.
    let (ok, browser) = call(&Message::Browser { thread: a, call: BrowserCall::Reload });
    assert!(!ok && browser == "browser not ready");

    // A title from the agent's own tool.
    let title = serde_json::to_string(&Message::Title { thread: b, title: "Renamed by its agent".into() }).unwrap();
    let mut stream = chat_core::local_socket::connect(chat_core::worktree_tool::socket().unwrap()).unwrap();
    writeln!(stream, "{title}").unwrap();
    let mut ok = String::new();
    BufReader::new(&stream).read_line(&mut ok).unwrap();
    assert_eq!(ok.trim(), "ok");
    assert_eq!(app.with(|c| c.thread(b).unwrap().title.to_string()), "Renamed by its agent");

    // ── Search finds what was said ─────────────────────────────────────────
    let found = rt.block_on(chat_lib::commands::run_search(&app, place.project, "first message".into())).unwrap();
    assert!(found.iter().any(|h| h.thread == b));

    // ── Saved, and read back by a new app ──────────────────────────────────
    let blocks_a = app.with(|c| {
        c.save_now();
        c.thread(a).unwrap().blocks.len()
    });
    app.with(|c| {
        for t in c.projects.iter_mut().flat_map(|p| &mut p.threads) {
            t.session = None;
        }
    });
    drop(app);
    let again = App::new(Arc::new(Collect::default()), rt.handle().clone(), Options { listen: true, notify: false });
    again.with(|c| {
        let p = c.projects.iter().position(|p| p.path.as_deref() == Some(project.as_path())).unwrap();
        let t = c.projects[p].threads.iter_mut().find(|t| t.stored == Some(a_row)).expect("a, saved");
        assert!(t.unloaded && t.title.as_ref() == "hello there");
        assert!(t.state == ThreadState::Done);
        c.store.as_ref().unwrap().load_blocks(t);
        assert_eq!(t.blocks.len(), blocks_a);
        assert!(t.blocks.iter().any(|b| matches!(b, Block::Text(s) if s.contains("You said: hello there"))));
        let b = c.projects[p].threads.iter().find(|t| t.stored == Some(b_row)).expect("b, saved");
        assert_eq!(b.title.as_ref(), "Renamed by its agent");
        let child = c.projects[p].threads.iter().find(|t| t.stored == Some(child_row)).expect("the child, saved");
        assert!(child.hidden && child.parent == Some(a_row));
        let saved = c.tasks.iter().find(|t| t.id == task).expect("the task, saved");
        assert_eq!((saved.status, saved.delivery), (TaskStatus::Completed, Delivery::Delivered));
        assert_eq!(c.settings.last_open.as_ref().and_then(|l| l.thread), Some(a_row), "the place is kept");
    });
    let boot = again.with(|c| c.bootstrap("main"));
    assert_eq!(boot.place.map(|p| p.thread), again.with(|c| c.thread_place(a_row)).map(|p| p.thread), "it opens where it was left");
    drop(again);
    rt.shutdown_timeout(Duration::from_secs(2));
}
