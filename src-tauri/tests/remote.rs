//! A paired phone, served as the GPUI app's e2e `serves_a_paired_phone` served
//! it, with the same assertions on the same JSON: it pairs, is let in only
//! once accepted, sees projects, threads and a transcript, moves projects,
//! starts threads, answers a permission and the agent's questions, sends
//! files, and is turned away once removed. Messages are fed in as the
//! transport would deliver them, through a stand-in for the iroh endpoint.
use chat_core::remote::{ConnId, Incoming};
use chat_lib::{
    compose::Mentions,
    emit::Emit,
    remote::{Remote, SentFile, Transport, project_key},
    state::{App, Options},
};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

struct Quiet;
impl Emit for Quiet {
    fn emit(&self, _: &str, _: Value) {}
    fn emit_to(&self, _: &str, _: &str, _: Value) {}
}

/// The endpoint's part: what it's told to let in, share, and keep.
#[derive(Default)]
struct Fake {
    admitted: Mutex<HashSet<ConnId>>,
    uploads: Mutex<HashMap<(ConnId, String), PathBuf>>,
    closed: Mutex<Vec<ConnId>>,
}
impl Fake {
    /// As if `conn` had sent the file at `path` and been given `token`; whether it was let in to.
    fn uploaded(&self, conn: ConnId, token: &str, path: PathBuf) -> bool {
        self.uploads.lock().unwrap().insert((conn, token.into()), path);
        self.admitted.lock().unwrap().contains(&conn)
    }
}
impl Transport for Fake {
    fn id(&self) -> String {
        "mac-endpoint-id".into()
    }
    fn send(&self, _: ConnId, _: String) {}
    fn allow(&self, _: ConnId, _: Vec<(String, PathBuf)>) {}
    fn admit(&self, conn: ConnId) {
        self.admitted.lock().unwrap().insert(conn);
    }
    fn upload(&self, conn: ConnId, token: &str) -> Option<PathBuf> {
        self.uploads.lock().unwrap().get(&(conn, token.to_string())).cloned()
    }
    fn close(&self, conn: ConnId) {
        self.closed.lock().unwrap().push(conn);
    }
}

fn sh(dir: &Path, args: &[&str]) {
    let ok = std::process::Command::new(args[0]).args(&args[1..]).current_dir(dir).status().unwrap().success();
    assert!(ok, "{args:?}");
}

/// A committed project and a settings folder that runs the stand-in agent.
fn fixture() -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!("chat-tauri-remote-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    let project = base.join("demo");
    std::fs::create_dir_all(project.join("src")).unwrap();
    let project = dunce::canonicalize(&project).unwrap();
    std::fs::write(project.join("src/main.rs"), "fn main() {\n    println!(\"hello\");\n}\n").unwrap();
    sh(&project, &["git", "init", "-q"]);
    sh(&project, &["git", "add", "."]);
    sh(&project, &["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"]);
    // Changed since, for the phone's Changes (the stand-in agent only shows its edit).
    std::fs::write(project.join("src/main.rs"), "fn main() {\n    println!(\"hello, you\");\n}\n").unwrap();
    let config = base.join("config");
    std::fs::create_dir_all(&config).unwrap();
    let mock = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/mock-agent.py");
    let settings = json!({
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
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// What went to `conn` of one `type`, in order.
fn sent(remote: &Remote, conn: ConnId, kind: &str) -> Vec<Value> {
    remote.sent(conn).iter().filter_map(|t| serde_json::from_str::<Value>(t).ok()).filter(|v| v["type"] == kind).collect()
}

fn line(remote: &Remote, conn: ConnId, value: Value) {
    remote.incoming(Incoming::Line { conn, line: value.to_string() });
}

#[test]
fn serves_a_paired_phone() {
    let (project, config) = fixture();
    // SAFETY: the only test in this process, set before anything reads it.
    unsafe { std::env::set_var("CHAT_CONFIG_DIR", &config) };
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
    let app = App::new(Arc::new(Quiet), rt.handle().clone(), Options { listen: false, notify: false });
    let remote = Remote::new(app.clone(), Arc::new(Quiet), Box::new(|| {}));
    remote.record();
    let fake = Arc::new(Fake::default());
    remote.attach(fake.clone(), None);
    assert!(remote.view().enabled);

    remote.start_pairing();
    let mac = remote.mac_id().expect("the endpoint is up");
    let secret = remote.pairing_secret().expect("pairing");
    assert!(remote.view().pairing.is_some_and(|p| p.qr.starts_with("<svg") && p.request.is_none()), "the QR code in the popover");

    // A phone without the secret is turned away.
    remote.incoming(Incoming::Hello { conn: 9, device: "stranger".into(), name: "X".into(), secret: Some("wrong".into()) });
    assert_eq!(sent(&remote, 9, "rejected").len(), 1);

    // With it, it waits for the computer, seeing the same code the phone computes.
    remote.incoming(Incoming::Hello { conn: 1, device: "phone".into(), name: "Test phone".into(), secret: Some(secret.clone()) });
    let pairing = sent(&remote, 1, "pairing");
    let code = chat_core::remote::pair_code(&mac, "phone", &secret);
    assert_eq!(pairing[0]["code"], code.as_str());
    assert!(pairing[0]["mac"].is_string());
    line(&remote, 1, json!({"type": "view"}));
    assert!(sent(&remote, 1, "projects").is_empty(), "nothing shown before it's accepted");
    let request = remote.view().pairing.and_then(|p| p.request).expect("the code to compare");
    assert_eq!((request.name.as_str(), request.code.as_str()), ("Test phone", code.as_str()));

    remote.end_pairing(true);
    assert!(remote.view().pairing.is_none(), "back to the device list");
    assert_eq!(sent(&remote, 1, "paired").len(), 1);
    assert_eq!(remote.devices(), vec!["phone".to_string()]);
    let shown = remote.view();
    assert!(shown.devices[0].connected && shown.connected == 1, "connected");
    let projects = sent(&remote, 1, "projects");
    let key = project.display().to_string();
    let listed = projects.last().unwrap()["projects"].as_array().unwrap().clone();
    let mine = listed.iter().find(|p| p["key"] == key.as_str()).expect("the project is listed");
    for field in ["name", "lane", "waiting", "running", "unread", "latest", "active_at", "folded"] {
        assert!(mine.get(field).is_some(), "projects carry {field}");
    }
    assert_eq!(listed[0]["key"], "chats");

    // Projects dragged on the phone move on the rail, as dragged there.
    let base = project.parent().unwrap().to_path_buf();
    for name in ["second", "third"] {
        std::fs::create_dir_all(base.join(name)).unwrap();
        app.with(|c| c.open_folder(base.join(name)));
    }
    let rail = || -> Vec<String> { app.with(|c| c.projects.iter().map(project_key).collect()) };
    let order = rail();
    assert_eq!(order.len(), 4, "chats and three projects");
    let (a, b, c) = (order[1].clone(), order[2].clone(), order[3].clone());
    line(&remote, 1, json!({"type": "move_project", "project": c, "before": a}));
    assert_eq!(rail()[1..], [c.clone(), a.clone(), b.clone()], "moved above");
    line(&remote, 1, json!({"type": "move_project", "project": c, "before": null}));
    assert_eq!(rail()[1..], [a.clone(), b.clone(), c.clone()], "moved last");
    line(&remote, 1, json!({"type": "move_project", "project": a, "before": c}));
    assert_eq!(rail()[1..], [b.clone(), a.clone(), c.clone()], "moved down, above another");
    line(&remote, 1, json!({"type": "move_project", "project": a, "before": "chats"}));
    assert_eq!(rail()[1..], [b.clone(), a.clone(), c.clone()], "nothing goes above chats");
    let listed = sent(&remote, 1, "projects");
    let keys: Vec<&str> = listed.last().unwrap()["projects"].as_array().unwrap().iter().filter_map(|p| p["key"].as_str()).collect();
    assert_eq!(keys[1..], [b.as_str(), a.as_str(), c.as_str()], "the phone hears the new order");

    line(&remote, 1, json!({"type": "ping"}));
    assert_eq!(sent(&remote, 1, "pong").len(), 1);
    line(&remote, 1, json!({"type": "set_mode", "thread": 1, "mode": "yolo"}));
    assert_eq!(sent(&remote, 1, "error").last().unwrap()["message"], "Unknown request", "modes stay on the computer");

    // Start a thread from the phone; the mock agent asks before editing.
    line(&remote, 1, json!({"type": "new_thread", "project": key, "text": "greet the user"}));
    let id = sent(&remote, 1, "created")[0]["thread"].as_u64().unwrap() as usize;
    line(&remote, 1, json!({"type": "view", "project": key, "thread": id}));
    let permission = || {
        sent(&remote, 1, "thread").last().and_then(|t| t["thread"]["blocks"].as_array()?.iter().find(|b| b["kind"] == "permission" && b["chosen"].is_null()).cloned())
    };
    wait("the permission request on the phone", 60, || {
        remote.tick();
        permission().is_some()
    });
    let asked = permission().unwrap();
    assert!(asked["answers"].as_array().unwrap().iter().any(|a| a["id"] == "yes"));
    for field in ["index", "id", "title", "detail", "tool", "answers"] {
        assert!(asked.get(field).is_some(), "permissions carry {field}");
    }
    let threads = sent(&remote, 1, "threads");
    let row = threads.last().unwrap()["threads"].as_array().unwrap().iter().find(|t| t["id"] == id).cloned().expect("the thread is listed");
    assert_eq!(row["waiting"], true);
    assert_eq!(row["state"], "waiting");
    assert_eq!(row["title"], "greet the user");

    // An answer the agent didn't offer is ignored; a real one goes through.
    line(&remote, 1, json!({"type": "answer", "thread": id, "permission": asked["id"], "answer": "sudo"}));
    remote.tick();
    assert!(permission().is_some());
    line(&remote, 1, json!({"type": "answer", "thread": id, "permission": asked["id"], "answer": "yes"}));
    let done = || {
        sent(&remote, 1, "thread").last().is_some_and(|t| {
            t["thread"]["state"] == "done" && t["thread"]["blocks"].as_array().unwrap().iter().any(|b| b["kind"] == "text" && b["text"].as_str().unwrap().contains("Done."))
        })
    };
    wait("the turn to finish on the phone", 60, || {
        remote.tick();
        done()
    });

    // Beside the transcript: the Context page's contents and git's changes.
    let detail = sent(&remote, 1, "thread").last().unwrap()["thread"].clone();
    for field in ["id", "project", "project_name", "cwd", "title", "state", "agent", "settings", "model", "effort", "mode", "queued", "problem", "truncated", "blocks", "context"] {
        assert!(detail.get(field).is_some(), "threads carry {field}");
    }
    assert_eq!(detail["agent"], "Mock");
    assert!(detail["model"].is_string(), "the mock agent's model");
    assert!(detail["blocks"].as_array().unwrap().iter().any(|b| b["kind"] == "tool" && b["files"].as_array().is_some_and(|f| f.iter().any(|f| f == "src/main.rs"))));
    assert!(detail["blocks"].as_array().unwrap().iter().any(|b| b["kind"] == "ended" && b["worked_ms"].is_u64()));
    assert!(!detail["context"]["plan"].as_array().unwrap().is_empty(), "the mock agent's plan");
    assert!(detail["context"]["files"].as_array().unwrap().iter().any(|f| f["path"] == "src/main.rs" && f["touch"] != "read"));
    wait("git's changes on the phone", 30, || {
        remote.tick();
        sent(&remote, 1, "changes").last().is_some_and(|c| {
            c["repos"].as_array().unwrap().iter().any(|r| r["unstaged"].as_array().is_some_and(|u| u.iter().any(|f| f["path"] == "src/main.rs" && f["status"] == "M")))
        })
    });

    // The agent's questions, answered from the phone: an offered choice and
    // the free-text companion; a choice it didn't offer is dropped.
    line(&remote, 1, json!({"type": "new_thread", "project": key, "text": "a question for you"}));
    let id = sent(&remote, 1, "created").last().unwrap()["thread"].as_u64().unwrap() as usize;
    line(&remote, 1, json!({"type": "view", "project": key, "thread": id}));
    let open_ask = || {
        sent(&remote, 1, "thread").last().and_then(|t| {
            if t["thread"]["id"] != id {
                return None;
            }
            t["thread"]["blocks"].as_array()?.iter().find(|b| b["kind"] == "ask" && b["open"] == true).cloned()
        })
    };
    wait("the questions on the phone", 60, || {
        remote.tick();
        open_ask().is_some()
    });
    let ask = open_ask().unwrap();
    let first = &ask["questions"][0];
    assert_eq!(first["kind"], "single");
    assert!(first["choices"].as_array().unwrap().iter().any(|c| c["value"] == "Redis"));
    line(&remote, 1, json!({
        "type": "reply", "thread": id, "ask": ask["id"],
        "picks": {"question_0": ["Redis", "Mongo"], "question_0_custom": ["ignored"]},
        "typed": {"question_0_custom": "it's fast"},
    }));
    wait("the agent to get the answers", 60, || {
        remote.tick();
        sent(&remote, 1, "thread").last().is_some_and(|t| {
            t["thread"]["blocks"].as_array().unwrap().iter().any(|b| b["kind"] == "text" && b["text"].as_str().unwrap().contains("Redis") && b["text"].as_str().unwrap().contains("it's fast"))
        })
    });
    let answered = sent(&remote, 1, "thread").last().unwrap()["thread"]["blocks"].as_array().unwrap().iter().find(|b| b["kind"] == "ask").unwrap()["answered"].clone();
    assert!(answered.to_string().contains("Redis") && !answered.to_string().contains("Mongo"), "{answered}");
    line(&remote, 1, json!({"type": "reply", "thread": id, "ask": ask["id"], "skip": true}));
    let error = sent(&remote, 1, "ask_error").last().unwrap().clone();
    assert!(error["message"].as_str().unwrap().contains("already answered"));
    assert_eq!((error["thread"].as_u64(), error["ask"].clone()), (Some(id as u64), ask["id"].clone()));

    // Files sent ahead of a message go in as chips for the computer's copies;
    // a token it never gave out is left out.
    let shot = project.parent().unwrap().join("upload.png");
    std::fs::write(&shot, b"png").unwrap();
    assert!(fake.uploaded(1, "tok", shot.clone()), "an accepted phone may send files");
    line(&remote, 1, json!({
        "type": "new_thread", "project": key, "text": "what's this?",
        "files": [{"ref": "tok", "name": "IMG_0001.png"}, {"ref": "forged", "name": "secret.txt"}],
    }));
    let id = sent(&remote, 1, "created").last().unwrap()["thread"].as_u64().unwrap() as usize;
    line(&remote, 1, json!({"type": "view", "project": key, "thread": id}));
    remote.tick();
    let thread = sent(&remote, 1, "thread").last().unwrap()["thread"].clone();
    assert_eq!(thread["title"], "IMG_0001.png what's this?");
    let asked = thread["blocks"][0]["text"].as_str().unwrap().to_string();
    assert!(asked.starts_with("[IMG\\_0001.png](<chip:") && asked.contains(&format!("|@{}>)", shot.display())), "{asked}");
    assert!(asked.ends_with(" what's this?") && !asked.contains("secret"), "{asked}");
    // The picture it sent comes back as media the phone can fetch.
    let media = thread["blocks"][0]["media"].as_array().cloned().unwrap_or_default();
    assert!(media.iter().any(|m| m["name"] == "upload.png" && m["kind"] == "image" && m["exists"] == true && m["ref"].is_string()), "{media:?}");

    // A phone that places its files: each goes where its mark is in the text.
    let files = [("tok", "a.png"), ("forged", "b.txt")].map(|(token, name)| SentFile { token: token.into(), name: name.into() });
    assert_eq!(remote.message(1, "compare \u{FFFC} with \u{FFFC} please", &files).render(Mentions::Names), "compare a.png with  please");

    // A known phone comes back in without the secret; removed, it's turned away.
    remote.incoming(Incoming::Hello { conn: 2, device: "phone".into(), name: "Test phone".into(), secret: None });
    assert_eq!(sent(&remote, 2, "welcome").len(), 1);
    assert!(!sent(&remote, 2, "projects").is_empty(), "and is shown the projects at once");
    remote.incoming(Incoming::Path { conn: 2, direct: true });
    assert_eq!(sent(&remote, 2, "path").last().unwrap()["direct"], true);
    assert!(remote.view().devices[0].direct);
    remote.remove_device("phone");
    assert_eq!(sent(&remote, 2, "rejected").len(), 1);
    assert!(fake.closed.lock().unwrap().contains(&2));
    remote.incoming(Incoming::Hello { conn: 3, device: "phone".into(), name: "Test phone".into(), secret: None });
    assert_eq!(sent(&remote, 3, "rejected").len(), 1);

    // Off, nothing is served; the devices stay paired (none left here).
    remote.set_enabled(false);
    assert!(!remote.view().enabled && remote.mac_id().is_none());
    drop(remote);
    app.with(|c| c.save_now());
    let _ = std::fs::remove_dir_all(project.parent().unwrap());
}
