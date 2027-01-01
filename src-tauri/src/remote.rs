//! Remote access from paired phones (ported from the GPUI workspace's
//! remote.rs): who's let in, what they're shown, and what they can do. The
//! transport is `chat_core::remote`; this is the computer's side of the
//! conversation, acting on the same state the interface does, and the
//! devices popover's state (`src/remote/`).
//!
//! A phone sees projects, threads and transcripts, sends messages, stops turns
//! and answers permission requests. It can't change a thread's mode, model or
//! effort: escalating what an agent may do stays on the computer.
//!
//! The JSON lines going either way are the iPhone app's protocol
//! (`mobile/`): their shapes must stay as they are.
use crate::{
    compose::{Chip, Draft, OBJ},
    emit::Emit,
    state::{App, Core},
};
use chat_core::{
    agent::{QuestionKind, Role, Step},
    model::{AskOutcome, Block, Project, Sender, Thread, ThreadState, Touch},
    remote::{ConnId, Device, Incoming, KeySource, Saved, Server},
};
use futures::{StreamExt, channel::mpsc::UnboundedReceiver};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, Weak},
    time::{Duration, Instant},
};
use tauri::State;

/// How often git is read again for a folder a phone is looking at.
const GIT_EVERY: Duration = Duration::from_secs(3);
/// A pairing QR code stays valid this long.
const PAIRING_TTL: Duration = Duration::from_secs(5 * 60);
/// How often phones are sent what changed.
const PUSH_EVERY: Duration = Duration::from_millis(400);
/// The most transcript blocks sent at once, from the end.
const MAX_BLOCKS: usize = 300;
/// The most of a tool's output sent, from its end.
const MAX_OUTPUT: usize = 3000;
/// The longest message a phone may send.
const MAX_TEXT: usize = 100_000;
/// Where a phone puts a file in its message's text (the object replacement
/// character, the same one the composer keeps chips at).
const PLACED: char = OBJ;
/// The event the popover's state goes out on.
pub const EVENT: &str = "remote";

/// What carries lines to phones: the iroh endpoint, or the tests' stand-in.
pub trait Transport: Send + Sync + 'static {
    /// What a phone dials: the endpoint's public key.
    fn id(&self) -> String;
    fn send(&self, conn: ConnId, line: String);
    /// Let this connection fetch these files, by their tokens, from now on.
    fn allow(&self, conn: ConnId, files: Vec<(String, PathBuf)>);
    /// Let this connection send files: it's been let in.
    fn admit(&self, conn: ConnId);
    /// Where a file this connection sent was kept, by the token it was given.
    fn upload(&self, conn: ConnId, token: &str) -> Option<PathBuf>;
    fn close(&self, conn: ConnId);
}

impl Transport for Server {
    fn id(&self) -> String {
        Server::id(self).to_string()
    }
    fn send(&self, conn: ConnId, line: String) {
        Server::send(self, conn, line)
    }
    fn allow(&self, conn: ConnId, files: Vec<(String, PathBuf)>) {
        Server::allow(self, conn, files)
    }
    fn admit(&self, conn: ConnId) {
        Server::admit(self, conn)
    }
    fn upload(&self, conn: ConnId, token: &str) -> Option<PathBuf> {
        Server::upload(self, conn, token)
    }
    fn close(&self, conn: ConnId) {
        Server::close(self, conn)
    }
}

/// Remote access, shared by the commands, the transport's loop and the pushes.
#[derive(Clone)]
pub struct Remote(Arc<Shared>);

struct Shared {
    app: App,
    emit: Arc<dyn Emit>,
    /// Brings the window forward, for a phone asking to pair.
    attention: Box<dyn Fn() + Send + Sync>,
    state: Mutex<RemoteState>,
}

struct RemoteState {
    saved: Saved,
    transport: Option<Arc<dyn Transport>>,
    conns: HashMap<ConnId, Conn>,
    pairing: Option<Pairing>,
    error: Option<String>,
    /// The key is being read (perhaps behind a Keychain prompt); the server starts after.
    starting: bool,
    /// "Pair device…" was chosen before the server was up.
    pair_when_ready: bool,
    mac_name: String,
    /// Counts starts and stops, so the loops of an old run know to end.
    run: u64,
    /// Git's view of folders phones are looking at, read in the background
    /// every so often while they look: when, and what it said.
    git: HashMap<PathBuf, (Instant, Value)>,
    git_reading: HashSet<PathBuf>,
    /// The paths each message names, by a hash of its text, so transcripts
    /// aren't parsed again on every push.
    mentions: HashMap<u64, Arc<Vec<String>>>,
    /// Pushes so far; every few, transcripts are rebuilt whether or not they
    /// seem to have changed, to catch changes that don't show in them.
    ticks: u64,
    /// What the popover was last told, so it's only told again on a change.
    shown: Option<RemoteView>,
    /// Everything sent, when recording (the tests read it).
    log: Option<Vec<(ConnId, String)>>,
}

struct Conn {
    device: String,
    /// Let in: a paired device, or one just accepted. Until then nothing it asks is done.
    authorized: bool,
    direct: bool,
    /// What it's looking at: a project's threads, a thread's transcript.
    project: Option<String>,
    thread: Option<usize>,
    /// A hash of what was last sent of each kind, so only changes go out.
    /// Projects, threads, the transcript, and its folders' git changes.
    sent: [Option<u64>; 4],
    /// The thread whose transcript was last built for it, and its fingerprint then.
    built: Option<(usize, u64)>,
}

struct Pairing {
    secret: String,
    started: Instant,
    expires_at: i64,
    /// The QR code, drawn.
    qr: String,
    request: Option<PairRequest>,
}

struct PairRequest {
    conn: ConnId,
    device: String,
    name: String,
    code: String,
}

// ── What the popover shows ──────────────────────────────────────────────────

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RemoteView {
    pub enabled: bool,
    /// Getting ready: the key is being read, or pairing waits for the endpoint.
    pub starting: bool,
    pub pair_when_ready: bool,
    pub error: Option<String>,
    /// "Mac", "PC" or "computer", for the popover's words.
    pub computer: &'static str,
    pub devices: Vec<DeviceView>,
    /// Paired devices connected now, each once however many links it has.
    pub connected: usize,
    pub pairing: Option<PairingView>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub connected: bool,
    pub direct: bool,
    pub last_seen: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PairingView {
    /// An SVG of the QR code a phone scans.
    pub qr: String,
    /// When the code stops working, in ms since the epoch.
    pub expires_at: i64,
    /// A phone holding the code, waiting to be accepted.
    pub request: Option<PairRequestView>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PairRequestView {
    pub name: String,
    /// Six digits, the same as the phone shows.
    pub code: String,
}

// ── What phones ask ─────────────────────────────────────────────────────────

/// What a phone asks for, once it's in.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Request {
    View {
        #[serde(default)]
        project: Option<String>,
        #[serde(default)]
        thread: Option<usize>,
    },
    Send {
        thread: usize,
        text: String,
        #[serde(default)]
        files: Vec<SentFile>,
    },
    NewThread {
        project: String,
        text: String,
        #[serde(default)]
        files: Vec<SentFile>,
    },
    Stop {
        thread: usize,
    },
    Answer {
        thread: usize,
        permission: u64,
        answer: Option<String>,
    },
    /// Answers to the agent's questions: choices by field, what's typed by
    /// field; or, with `skip`, none.
    Reply {
        thread: usize,
        ask: u64,
        #[serde(default)]
        picks: BTreeMap<String, Vec<String>>,
        #[serde(default)]
        typed: HashMap<String, String>,
        #[serde(default)]
        skip: bool,
    },
    /// Put a project just above `before`, or last; by key. Chats stay first.
    MoveProject {
        project: String,
        #[serde(default)]
        before: Option<String>,
    },
    Ping,
}

/// A file the phone sent ahead of a message, by the token it was given back,
/// and the name it had there.
#[derive(Clone, Deserialize)]
pub struct SentFile {
    #[serde(rename = "ref")]
    pub token: String,
    pub name: String,
}

#[derive(Serialize)]
struct ProjectInfo {
    key: String,
    name: String,
    lane: usize,
    waiting: usize,
    running: usize,
    unread: usize,
    latest: Option<String>,
    active_at: Option<i64>,
    /// Folded away at the foot of the rail; the phone lists it last too.
    folded: bool,
}

#[derive(Serialize)]
struct ThreadInfo {
    id: usize,
    title: String,
    state: &'static str,
    unread: bool,
    waiting: bool,
    problem: Option<String>,
    active_at: Option<i64>,
}

fn state_name(state: ThreadState) -> &'static str {
    match state {
        ThreadState::Idle => "idle",
        ThreadState::Running => "running",
        ThreadState::Waiting => "waiting",
        ThreadState::Done => "done",
        ThreadState::Failed => "failed",
    }
}

/// How a phone names a project: its folder, or `chats` for the folderless one.
pub fn project_key(project: &Project) -> String {
    project.path.as_ref().map_or_else(|| "chats".into(), |p| p.display().to_string())
}

/// The end of `text`, at most `max` bytes, cut on a character boundary.
fn tail(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

fn hash(value: impl Hash) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    value.hash(&mut h);
    h.finish()
}

/// The QR code for `text`, as an SVG a module to a unit.
fn qr_svg(text: &str) -> String {
    let Ok(code) = qrcode::QrCode::with_error_correction_level(text.as_bytes(), qrcode::EcLevel::M) else { return String::new() };
    let n = code.width();
    let mut path = String::new();
    for (k, color) in code.to_colors().into_iter().enumerate() {
        if color == qrcode::Color::Dark {
            path.push_str(&format!("M{} {}h1v1h-1z", k % n, k / n));
        }
    }
    // Crisp edges, so neighbouring modules meet without seams.
    format!(r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {n} {n}" shape-rendering="crispEdges"><path fill="#111111" d="{path}"/></svg>"##)
}

impl Remote {
    /// Remote access as it was left; call [`Remote::init`] to pick it up.
    pub fn new(app: App, emit: Arc<dyn Emit>, attention: Box<dyn Fn() + Send + Sync>) -> Remote {
        Remote(Arc::new(Shared {
            app,
            emit,
            attention,
            state: Mutex::new(RemoteState {
                saved: Saved::load(),
                transport: None,
                conns: HashMap::new(),
                pairing: None,
                error: None,
                starting: false,
                pair_when_ready: false,
                mac_name: chat_core::remote::mac_name(),
                run: 0,
                git: HashMap::new(),
                git_reading: HashSet::new(),
                mentions: HashMap::new(),
                ticks: 0,
                shown: None,
                log: None,
            }),
        }))
    }

    fn lock(&self) -> MutexGuard<'_, RemoteState> {
        self.0.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    fn downgrade(&self) -> Weak<Shared> {
        Arc::downgrade(&self.0)
    }
    fn upgrade(weak: &Weak<Shared>) -> Option<Remote> {
        weak.upgrade().map(Remote)
    }

    /// Pick up where it was left: on if it was on.
    pub fn init(&self) {
        if self.lock().saved.enabled {
            self.start();
        }
    }

    /// Keep everything sent, for [`Remote::sent`] to read.
    pub fn record(&self) {
        self.lock().log = Some(Vec::new());
    }
    /// Everything sent to `conn` so far, while recording.
    pub fn sent(&self, conn: ConnId) -> Vec<String> {
        self.lock().log.iter().flatten().filter(|(c, _)| *c == conn).map(|(_, t)| t.clone()).collect()
    }
    pub fn mac_id(&self) -> Option<String> {
        self.lock().transport.as_ref().map(|t| t.id())
    }
    pub fn pairing_secret(&self) -> Option<String> {
        self.lock().pairing.as_ref().map(|p| p.secret.clone())
    }
    pub fn devices(&self) -> Vec<String> {
        self.lock().saved.devices.iter().map(|d| d.id.clone()).collect()
    }

    /// Read the key off the runtime's workers, since the Keychain may ask first, then start.
    fn start(&self) {
        let in_file = {
            let mut st = self.lock();
            if st.transport.is_some() || st.starting {
                return;
            }
            st.starting = true;
            st.error = None;
            st.saved.key.clone()
        };
        let weak = self.downgrade();
        let rt = self.0.app.0.rt.clone();
        rt.spawn(async move {
            let Ok((key, source)) = tokio::task::spawn_blocking(move || chat_core::remote::load_key(in_file.as_deref())).await else { return };
            if let Some(remote) = Remote::upgrade(&weak) {
                remote.serve(key, source);
            }
        });
        self.publish();
    }

    fn serve(&self, key: [u8; 32], source: KeySource) {
        {
            let mut st = self.lock();
            st.starting = false;
            if !st.saved.enabled {
                drop(st);
                return self.publish();
            }
            // Kept where it was read from: out of the file once it's in the Keychain.
            let in_file = match source {
                KeySource::Keychain => None,
                KeySource::File => Some(hex::encode(key)),
            };
            if st.saved.key != in_file {
                st.saved.key = in_file;
                let _ = st.saved.save();
            }
        }
        let (server, incoming) = Server::start(key);
        self.attach(Arc::new(server), Some(incoming));
    }

    /// Serve phones over `transport`, hearing from them on `incoming` (or
    /// through [`Remote::incoming`] directly, as the tests do).
    pub fn attach(&self, transport: Arc<dyn Transport>, incoming: Option<UnboundedReceiver<Incoming>>) {
        let run = {
            let mut st = self.lock();
            st.saved.enabled = true;
            st.starting = false;
            st.transport = Some(transport);
            st.run += 1;
            st.run
        };
        let rt = self.0.app.0.rt.clone();
        if let Some(mut incoming) = incoming {
            let weak = self.downgrade();
            rt.spawn(async move {
                while let Some(message) = incoming.next().await {
                    let Some(remote) = Remote::upgrade(&weak) else { break };
                    if remote.lock().run != run {
                        break;
                    }
                    remote.incoming(message);
                }
            });
        }
        let weak = self.downgrade();
        rt.spawn(async move {
            loop {
                tokio::time::sleep(PUSH_EVERY).await;
                let Some(remote) = Remote::upgrade(&weak) else { break };
                if remote.lock().run != run {
                    break;
                }
                remote.tick();
            }
        });
        if std::mem::take(&mut self.lock().pair_when_ready) {
            self.start_pairing();
        }
        self.publish();
    }

    fn stop(st: &mut RemoteState) {
        st.transport = None;
        st.starting = false;
        st.pair_when_ready = false;
        st.conns.clear();
        st.pairing = None;
        st.run += 1;
    }

    pub fn set_enabled(&self, on: bool) {
        {
            let mut st = self.lock();
            st.saved.enabled = on;
            let _ = st.saved.save();
            if !on {
                Self::stop(&mut st);
            }
        }
        if on {
            self.start();
        }
        self.publish();
    }

    /// Tell the popover what changed, if anything did.
    fn publish(&self) {
        let view = {
            let mut st = self.lock();
            let view = st.view();
            if st.shown.as_ref() == Some(&view) {
                return;
            }
            st.shown = Some(view.clone());
            view
        };
        self.0.emit.emit(EVENT, serde_json::to_value(&view).unwrap_or_default());
    }

    pub fn view(&self) -> RemoteView {
        self.lock().view()
    }

    /// Something the transport heard.
    pub fn incoming(&self, message: Incoming) {
        let mut st = self.lock();
        let mut attention = false;
        // What a phone asks may change what it's shown: build it all again.
        for c in st.conns.values_mut() {
            c.built = None;
        }
        match message {
            Incoming::Failed(error) => {
                st.error = Some(format!("Couldn't start remote access: {error}"));
                Self::stop(&mut st);
            }
            Incoming::Hello { conn, device, name, secret } => attention = self.hello(&mut st, conn, device, name, secret),
            Incoming::Line { conn, line } => {
                if st.conns.get(&conn).is_some_and(|c| c.authorized) {
                    match serde_json::from_str::<Request>(&line) {
                        Ok(request) => self.request(&mut st, conn, request),
                        Err(_) => st.out(conn, json!({"type": "error", "message": "Unknown request"})),
                    }
                }
            }
            Incoming::Path { conn, direct } => {
                if let Some(c) = st.conns.get_mut(&conn) {
                    c.direct = direct;
                }
                st.out(conn, json!({"type": "path", "direct": direct}));
            }
            Incoming::Closed { conn } => {
                st.conns.remove(&conn);
                if let Some(p) = &mut st.pairing
                    && p.request.as_ref().is_some_and(|r| r.conn == conn)
                {
                    p.request = None;
                }
            }
        }
        drop(st);
        // Off the lock: raising the window waits on the main thread, which may want the lock.
        if attention {
            (self.0.attention)();
        }
        self.publish();
    }

    /// A phone said who it is: a paired one is let in, one holding the
    /// pairing secret waits for the computer to accept it, anyone else is turned
    /// away. Says whether the window should come forward for it.
    fn hello(&self, st: &mut RemoteState, conn: ConnId, device: String, name: String, secret: Option<String>) -> bool {
        let Some(mac) = st.transport.as_ref().map(|t| t.id()) else { return false };
        let fresh = || Conn { device: device.clone(), authorized: false, direct: false, project: None, thread: None, sent: [None; 4], built: None };
        if let Some(known) = st.saved.devices.iter_mut().find(|d| d.id == device) {
            known.last_seen = Some(chrono::Utc::now().timestamp_millis());
            if !name.is_empty() {
                known.name = name;
            }
            let _ = st.saved.save();
            st.conns.insert(conn, Conn { authorized: true, ..fresh() });
            if let Some(t) = &st.transport {
                t.admit(conn);
            }
            let welcome = json!({"type": "welcome", "mac": st.mac_name});
            st.out(conn, welcome);
            self.tick_locked(st);
            return false;
        }
        let pairing = st.pairing.as_mut().filter(|p| p.started.elapsed() < PAIRING_TTL && p.request.is_none());
        if let (Some(pairing), Some(secret)) = (pairing, secret)
            && chat_core::remote::same_secret(&secret, &pairing.secret)
        {
            let code = chat_core::remote::pair_code(&mac, &device, &pairing.secret);
            pairing.request = Some(PairRequest { conn, device: device.clone(), name: if name.is_empty() { "Phone".into() } else { name }, code: code.clone() });
            st.conns.insert(conn, fresh());
            let asked = json!({"type": "pairing", "code": code, "mac": st.mac_name});
            st.out(conn, asked);
            return true;
        }
        st.out(conn, json!({"type": "rejected", "reason": format!("This phone isn't paired with this {}.", chat_core::platform::COMPUTER)}));
        if let Some(t) = &st.transport {
            t.close(conn);
        }
        false
    }

    pub fn start_pairing(&self) {
        if !self.lock().saved.enabled {
            self.set_enabled(true);
        }
        {
            let mut st = self.lock();
            let Some(mac) = st.transport.as_ref().map(|t| t.id()) else {
                // Still reading the key: pair once it's up.
                st.pair_when_ready = true;
                drop(st);
                return self.publish();
            };
            let secret = chat_core::remote::new_secret();
            let qr = qr_svg(&chat_core::remote::pair_url(&mac, &secret, &st.mac_name));
            let expires_at = chrono::Utc::now().timestamp_millis() + PAIRING_TTL.as_millis() as i64;
            st.pairing = Some(Pairing { secret, started: Instant::now(), expires_at, qr, request: None });
        }
        self.publish();
    }

    /// Stop pairing, when no phone has asked yet (the popover closed), or whatever the state (Cancel).
    pub fn cancel_pairing(&self, only_unasked: bool) {
        {
            let mut st = self.lock();
            st.pair_when_ready = false;
            if !only_unasked || st.pairing.as_ref().is_some_and(|p| p.request.is_none()) {
                st.pairing = None;
            }
        }
        self.publish();
    }

    pub fn end_pairing(&self, accept: bool) {
        {
            let mut st = self.lock();
            let Some(request) = st.pairing.take().and_then(|p| p.request) else {
                drop(st);
                return self.publish();
            };
            if accept {
                let now = chrono::Utc::now().timestamp_millis();
                st.saved.devices.retain(|d| d.id != request.device);
                st.saved.devices.push(Device { id: request.device, name: request.name, paired_at: now, last_seen: Some(now) });
                let _ = st.saved.save();
                if let Some(c) = st.conns.get_mut(&request.conn) {
                    c.authorized = true;
                    if let Some(t) = &st.transport {
                        t.admit(request.conn);
                    }
                }
                let paired = json!({"type": "paired", "mac": st.mac_name});
                st.out(request.conn, paired);
                self.tick_locked(&mut st);
            } else {
                st.out(request.conn, json!({"type": "rejected", "reason": format!("Pairing was declined on the {}.", chat_core::platform::COMPUTER)}));
                if let Some(t) = &st.transport {
                    t.close(request.conn);
                }
            }
        }
        self.publish();
    }

    pub fn remove_device(&self, id: &str) {
        {
            let mut st = self.lock();
            st.saved.devices.retain(|d| d.id != id);
            let _ = st.saved.save();
            let gone: Vec<ConnId> = st.conns.iter().filter(|(_, c)| c.device == id).map(|(k, _)| *k).collect();
            for conn in gone {
                st.conns.remove(&conn);
                st.out(conn, json!({"type": "rejected", "reason": format!("This phone was removed on the {}.", chat_core::platform::COMPUTER)}));
                if let Some(t) = &st.transport {
                    t.close(conn);
                }
            }
        }
        self.publish();
    }

    fn request(&self, st: &mut RemoteState, conn: ConnId, request: Request) {
        let app = &self.0.app;
        match request {
            Request::Ping => st.out(conn, json!({"type": "pong"})),
            Request::MoveProject { project, before } => {
                app.with(|c| {
                    let at = |key: &str| c.projects.iter().position(|p| project_key(p) == key);
                    let Some(from) = at(&project) else { return };
                    let to = match before.as_deref().map(at) {
                        Some(Some(b)) if from < b => b - 1,
                        Some(Some(b)) => b,
                        Some(None) => return,
                        None => c.projects.len() - 1,
                    };
                    let id = c.projects[from].id;
                    c.move_project(id, to);
                });
                self.tick_locked(st);
            }
            Request::View { project, thread } => {
                if let Some(id) = thread {
                    app.with(|c| c.load_blocks_soon(id));
                }
                if let Some(c) = st.conns.get_mut(&conn) {
                    c.project = project;
                    c.thread = thread;
                    c.sent[1] = None;
                    c.sent[2] = None;
                    c.sent[3] = None;
                }
                self.tick_locked(st);
            }
            Request::Send { thread, text, files } => {
                let message = st.message(conn, &text, &files);
                // Nothing to send: not a cue to continue or retry, as an empty composer is.
                if message.render(crate::compose::Mentions::Paths).trim().is_empty() {
                    return;
                }
                app.with(|c| {
                    if c.thread(thread).is_some() {
                        load_now(c, thread);
                        let _ = c.send(thread, &message);
                    }
                });
            }
            Request::NewThread { project, text, files } => {
                let made = app.with(|c| {
                    let p = c.projects.iter().position(|pr| project_key(pr) == project)?;
                    c.next_thread += 1;
                    let agent = c.starting_agent(p);
                    let mut thread = Thread::new(c.next_thread, agent);
                    thread.picks = c.starting_picks(p, agent);
                    let id = thread.id;
                    // At the end, so no index into the list moves; lists sort by activity.
                    c.projects[p].threads.push(thread);
                    c.changed(id);
                    Some(id)
                });
                let Some(id) = made else {
                    return st.out(conn, json!({"type": "error", "message": format!("That project isn't open on the {}.", chat_core::platform::COMPUTER)}));
                };
                let message = st.message(conn, &text, &files);
                app.with(|c| {
                    let _ = c.send(id, &message);
                });
                st.out(conn, json!({"type": "created", "thread": id}));
            }
            Request::Stop { thread } => app.with(|c| c.stop(thread)),
            Request::Answer { thread, permission, answer } => app.with(|c| {
                // Only an answer the agent offered; none dismisses.
                let offered = c.thread(thread).is_some_and(|t| {
                    t.blocks.iter().any(|b| match b {
                        Block::Permission(p) if p.id == permission && p.chosen.is_none() => answer.as_ref().is_none_or(|a| p.answers.iter().any(|x| &x.id == a)),
                        _ => false,
                    })
                });
                if offered {
                    c.answer(thread, permission, answer);
                }
            }),
            Request::Reply { thread, ask, picks, typed, skip } => {
                if let Err(message) = app.with(|c| reply(c, thread, ask, picks, typed, skip)) {
                    st.out(conn, json!({"type": "ask_error", "thread": thread, "ask": ask, "message": message}));
                }
            }
        }
    }

    /// A phone's message as the composer would hold it: see [`RemoteState::message`].
    pub fn message(&self, conn: ConnId, text: &str, files: &[SentFile]) -> Draft {
        self.lock().message(conn, text, files)
    }

    /// Send each phone what changed in what it's looking at; expire a stale pairing.
    pub fn tick(&self) {
        self.tick_locked(&mut self.lock());
        self.publish();
    }

    fn tick_locked(&self, st: &mut RemoteState) {
        if let Some(p) = &st.pairing
            && p.request.is_none()
            && p.started.elapsed() >= PAIRING_TTL
        {
            st.pairing = None;
        }
        if !st.conns.values().any(|c| c.authorized) {
            return;
        }
        st.ticks += 1;
        // Every 2s, rebuild what's shown even if nothing seems to have changed.
        let full = st.ticks % 5 == 0;
        type Looking = (ConnId, Option<String>, Option<usize>, Option<(usize, u64)>);
        let looking: Vec<Looking> = st.conns.iter().filter(|(_, c)| c.authorized).map(|(k, c)| (*k, c.project.clone(), c.thread, c.built)).collect();
        let mut reads: Vec<PathBuf> = Vec::new();
        let mut outs: Vec<(ConnId, [Option<String>; 4], Option<(usize, u64)>, Vec<(String, PathBuf)>)> = Vec::new();
        self.0.app.with(|c| {
            let projects = json!({"type": "projects", "mac": st.mac_name, "projects": project_infos(c)}).to_string();
            for (conn, project, thread, built) in looking {
                let mut out = [Some(projects.clone()), None, None, None];
                if let Some(key) = &project
                    && let Some(pr) = c.projects.iter().find(|p| &project_key(p) == key)
                {
                    out[1] = Some(json!({"type": "threads", "project": key, "threads": thread_infos(pr)}).to_string());
                }
                let at = thread.and_then(|id| c.thread_at(id).map(|at| (id, at)));
                let now = at.map(|(id, (p, i))| (id, fingerprint(&c.projects[p].threads[i])));
                let mut media = Vec::new();
                // Building a transcript reads every block and looks up the media
                // it names on disk: skip it while the thread hasn't changed.
                if let Some((id, (p, i))) = at
                    && (full || built != now)
                {
                    out[2] = Some(json!({"type": "thread", "thread": thread_detail(c, st, p, i, &mut media)}).to_string());
                    let folders = thread_folders(c, p, i);
                    reads.extend(folders.iter().cloned());
                    let repos: Vec<Value> = folders.iter().filter_map(|f| st.git.get(f).map(|(_, v)| v.clone())).collect();
                    out[3] = Some(json!({"type": "changes", "thread": id, "repos": repos, "loading": repos.len() < folders.len()}).to_string());
                }
                outs.push((conn, out, now, media));
            }
        });
        for (conn, out, built, media) in outs {
            if !media.is_empty()
                && let Some(t) = &st.transport
            {
                t.allow(conn, media);
            }
            let mut sent = match st.conns.get_mut(&conn) {
                Some(c) => {
                    c.built = built;
                    c.sent
                }
                None => continue,
            };
            for (k, text) in out.into_iter().enumerate() {
                let Some(text) = text else { continue };
                let h = hash(&text);
                if sent[k] != Some(h) {
                    sent[k] = Some(h);
                    st.log_and_send(conn, text);
                }
            }
            if let Some(c) = st.conns.get_mut(&conn) {
                c.sent = sent;
            }
        }
        self.read_git_soon(st, reads);
    }

    /// Read git's view of these folders in the background, unless a fresh one is at hand.
    fn read_git_soon(&self, st: &mut RemoteState, folders: Vec<PathBuf>) {
        for folder in folders {
            let fresh = st.git.get(&folder).is_some_and(|(at, _)| at.elapsed() < GIT_EVERY);
            if fresh || !st.git_reading.insert(folder.clone()) {
                continue;
            }
            let weak = self.downgrade();
            let rt = self.0.app.0.rt.clone();
            rt.spawn(async move {
                let read = folder.clone();
                let Ok(snapshot) = tokio::task::spawn_blocking(move || chat_core::git::snapshot(&read)).await else { return };
                let Some(remote) = Remote::upgrade(&weak) else { return };
                let mut st = remote.lock();
                st.git_reading.remove(&folder);
                let repo = repo_json(&folder, snapshot);
                st.git.insert(folder, (Instant::now(), repo));
                // The phone hears of it on the next push: rebuild what's shown.
                for c in st.conns.values_mut() {
                    c.built = None;
                }
            });
        }
    }
}

impl RemoteState {
    fn log_and_send(&mut self, conn: ConnId, text: String) {
        if let Some(log) = &mut self.log {
            log.push((conn, text.clone()));
        }
        if let Some(t) = &self.transport {
            t.send(conn, text);
        }
    }
    fn out(&mut self, conn: ConnId, value: Value) {
        self.log_and_send(conn, value.to_string());
    }

    fn view(&self) -> RemoteView {
        let devices = self
            .saved
            .devices
            .iter()
            .map(|d| {
                // Direct when any of its links is.
                let mut links = self.conns.values().filter(|c| c.authorized && c.device == d.id).peekable();
                let connected = links.peek().is_some();
                DeviceView { id: d.id.clone(), name: d.name.clone(), connected, direct: links.any(|c| c.direct), last_seen: d.last_seen }
            })
            .collect();
        RemoteView {
            enabled: self.saved.enabled,
            starting: self.starting,
            pair_when_ready: self.pair_when_ready,
            error: self.error.clone(),
            computer: chat_core::platform::COMPUTER,
            devices,
            connected: self.conns.values().filter(|c| c.authorized).map(|c| &c.device).collect::<HashSet<_>>().len(),
            pairing: self.pairing.as_ref().map(|p| PairingView {
                qr: p.qr.clone(),
                expires_at: p.expires_at,
                request: p.request.as_ref().map(|r| PairRequestView { name: r.name.clone(), code: r.code.clone() }),
            }),
        }
    }

    /// A phone's message as the composer would hold it, with a chip for each
    /// file it sent (ones the computer doesn't know are left out). Each U+FFFC
    /// in the text marks where the next file goes; files without a mark (all
    /// of them, from a phone that doesn't place them) go first.
    fn message(&self, conn: ConnId, text: &str, files: &[SentFile]) -> Draft {
        let chip = |file: &SentFile| -> Option<Chip> {
            let path = self.transport.as_ref()?.upload(conn, &file.token)?;
            let name: String = file.name.chars().filter(|c| !c.is_control()).take(120).collect();
            Some(path_chip(&path, name))
        };
        let text: String = text.trim().chars().take(MAX_TEXT).collect();
        let parts: Vec<&str> = text.split(PLACED).collect();
        let marks = parts.len() - 1;
        let mut draft = Draft::default();
        for file in files.iter().skip(marks) {
            if let Some(chip) = chip(file) {
                draft.text.push(OBJ);
                draft.text.push(' ');
                draft.chips.push(chip);
            }
        }
        for (i, part) in parts.iter().enumerate() {
            draft.text.push_str(part);
            if let Some(chip) = files.get(i).filter(|_| i < marks).and_then(chip) {
                draft.text.push(OBJ);
                draft.chips.push(chip);
            }
        }
        draft
    }
}

/// A chip for a file a phone sent, named as it was there.
fn path_chip(path: &Path, name: String) -> Chip {
    let sent = crate::mentions::sent_path(path, None);
    let image = chat_core::agent::is_image(&path.to_string_lossy());
    let label = if name.trim().is_empty() { path.file_name().unwrap_or(path.as_os_str()).to_string_lossy().into_owned() } else { name };
    Chip {
        label,
        reference: sent.clone(),
        sent,
        // As the composer names them (`iconPath` in src/composer/doc.ts).
        icon: if image { "app-icons/file-image.svg".into() } else { "icons/file.svg".into() },
        image: image.then(|| path.to_path_buf()),
    }
}

/// A thread's saved blocks read in now, under the lock: a message sent to it
/// must land after them, and titles only go on empty threads.
fn load_now(c: &mut Core, id: usize) {
    let Some(t) = c.thread(id) else { return };
    let Some(reader) = c.store.as_ref().and_then(|s| s.blocks_reader(t)) else { return };
    if let Some(loaded) = reader()
        && let Some(t) = c.thread_mut(id)
    {
        chat_core::store::fill_blocks(t, loaded);
    }
}

/// Answer a thread's questions from a phone, checked as the card checks
/// them. Only choices the agent offered are taken.
fn reply(c: &mut Core, id: usize, ask: u64, picks: BTreeMap<String, Vec<String>>, typed: HashMap<String, String>, skip: bool) -> Result<(), String> {
    let t = c.thread_mut(id).ok_or("No such thread.")?;
    let Some(a) = t.blocks.iter_mut().find_map(|b| match b {
        Block::Ask(a) if a.id == ask && a.outcome.is_none() => Some(a),
        _ => None,
    }) else {
        return Err("Those questions were already answered.".into());
    };
    if !skip {
        let mut kept = BTreeMap::new();
        for q in &a.questions {
            let given = picks.get(&q.field).cloned().unwrap_or_default();
            let valid: Vec<String> = match &q.kind {
                QuestionKind::Single(c) => given.into_iter().filter(|v| c.iter().any(|c| &c.value == v)).take(1).collect(),
                QuestionKind::Multi(c) => given.into_iter().filter(|v| c.iter().any(|c| &c.value == v)).collect(),
                QuestionKind::Yes => given.into_iter().filter(|v| v == "true" || v == "false").take(1).collect(),
                _ => Vec::new(),
            };
            if !valid.is_empty() {
                kept.insert(q.field.clone(), valid);
            }
        }
        a.picks = kept;
    }
    let typed: HashMap<String, String> = typed.into_iter().map(|(k, v)| (k, v.chars().take(MAX_TEXT).collect())).collect();
    c.ask_reply(id, ask, &typed, skip)
}

/// What changes when a thread's transcript does, cheaply: the blocks' kinds
/// and sizes, the state, the plan, the usage.
fn fingerprint(t: &Thread) -> u64 {
    let mut h = std::collections::hash_map::DefaultHasher::new();
    (t.blocks.len(), state_name(t.state), t.title.as_ref(), t.queued.len(), &t.problem, t.plan.len(), t.usage).hash(&mut h);
    for (step, _) in &t.plan {
        std::mem::discriminant(step).hash(&mut h);
    }
    for b in &t.blocks {
        std::mem::discriminant(b).hash(&mut h);
        match b {
            Block::User(m) => m.text.len().hash(&mut h),
            Block::Text(s) | Block::Notice(s) => s.len().hash(&mut h),
            Block::Tool(call) => (call.output.len(), std::mem::discriminant(&call.status), call.diffs.len(), call.title.len()).hash(&mut h),
            Block::Permission(p) => p.chosen.hash(&mut h),
            Block::Ask(a) => a.outcome.is_some().hash(&mut h),
            _ => {}
        }
    }
    h.finish()
}

fn project_infos(c: &Core) -> Vec<ProjectInfo> {
    let folds: Vec<bool> = c.project_views().iter().map(|v| v.folded).collect();
    c.projects
        .iter()
        .enumerate()
        .map(|(lane, p)| {
            let shown = p.threads.iter().filter(|t| !t.is_blank() && !t.hidden);
            let latest = shown.clone().max_by_key(|t| t.active_at.or(t.created_at).unwrap_or(0));
            ProjectInfo {
                key: project_key(p),
                name: p.name.clone(),
                lane,
                waiting: shown.clone().filter(|t| t.awaiting_user()).count(),
                running: shown.clone().filter(|t| t.state.busy() && !t.awaiting_user()).count(),
                unread: shown.clone().filter(|t| t.unread).count(),
                latest: latest.map(|t| t.title.to_string()),
                active_at: latest.and_then(|t| t.active_at.or(t.created_at)),
                folded: folds.get(lane).copied().unwrap_or(false),
            }
        })
        .collect()
}

fn thread_infos(project: &Project) -> Vec<ThreadInfo> {
    let mut threads: Vec<ThreadInfo> = project
        .threads
        .iter()
        .filter(|t| !t.is_blank() && !t.hidden)
        .map(|t| ThreadInfo {
            id: t.id,
            title: t.title.to_string(),
            state: state_name(t.state),
            unread: t.unread,
            waiting: t.awaiting_user(),
            problem: t.problem.clone(),
            active_at: t.active_at.or(t.created_at),
        })
        .collect();
    threads.sort_by(|a, b| b.active_at.cmp(&a.active_at));
    threads
}

/// The folders a thread works in: each of its project's, or the worktree
/// the agent said it uses for one.
fn thread_folders(c: &Core, p: usize, i: usize) -> Vec<PathBuf> {
    let t = &c.projects[p].threads[i];
    c.projects[p].roots().into_iter().map(|root| t.worktrees.get(&root).cloned().unwrap_or(root)).collect()
}

/// Who sent a message the person didn't, as the phone shows it.
fn sender_label(from: &Sender) -> Option<String> {
    match from {
        Sender::Person => None,
        Sender::Chat => Some("From Chat: your hand-offs' results".into()),
        Sender::Thread { title, .. } => Some(format!("From thread \u{201c}{title}\u{201d}")),
    }
}

/// The pictures and videos a message points at that are on this computer,
/// as the phone is told of them, each added to `shared` by its token.
fn message_media(st: &mut RemoteState, text: &str, folders: &[PathBuf], shared: &mut Vec<(String, PathBuf)>) -> Vec<Value> {
    if text.is_empty() {
        return Vec::new();
    }
    let named = {
        if st.mentions.len() > 4000 {
            st.mentions.clear();
        }
        st.mentions.entry(hash(text)).or_insert_with(|| Arc::new(mentioned_paths(text))).clone()
    };
    named
        .iter()
        .filter_map(|written| media_path(written, folders))
        .map(|path| {
            let kind = match media_kind(&path) {
                Some(Media::Video) => "video",
                _ => "image",
            };
            let meta = std::fs::metadata(&path).ok();
            let token = media_token(&path, meta.as_ref());
            let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let exists = meta.as_ref().is_some_and(|m| m.is_file());
            if exists {
                shared.push((token.clone(), path));
            }
            json!({"ref": token, "name": name, "kind": kind, "size": meta.map(|m| m.len()), "exists": exists})
        })
        .collect()
}

fn thread_detail(c: &Core, st: &mut RemoteState, p: usize, i: usize, shared: &mut Vec<(String, PathBuf)>) -> Value {
    let project = &c.projects[p];
    let t = &project.threads[i];
    let folders = thread_folders(c, p, i);
    let mut with_media = |mut block: Value, text: &str, shared: &mut Vec<(String, PathBuf)>| {
        let media = message_media(st, text, &folders, shared);
        if !media.is_empty() {
            block["media"] = media.into();
        }
        block
    };
    let setting = |role: Role| t.settings.iter().find(|s| s.role == role).map(|s| s.current_name().to_string());
    let settings: Vec<String> = [Role::Model, Role::Effort, Role::Mode].into_iter().filter_map(setting).collect();
    let tool = |id: &str| {
        t.blocks.iter().find_map(|b| match b {
            Block::Tool(call) if call.id == id => Some(call),
            _ => None,
        })
    };
    let start = t.blocks.len().saturating_sub(MAX_BLOCKS);
    let mut blocks: Vec<Value> = Vec::new();
    for (n, b) in t.blocks[start..].iter().enumerate() {
        let index = start + n;
        blocks.push(match b {
            Block::User(m) => with_media(json!({"kind": "user", "index": index, "text": m.text.to_string(), "at": m.at, "from": sender_label(&m.from)}), &m.text, shared),
            Block::Text(text) => with_media(json!({"kind": "text", "index": index, "text": text}), text, shared),
            Block::Thought(_) => continue,
            Block::Tool(call) => {
                let (adds, dels) = call.diffs.iter().fold((0, 0), |(a, d), diff| {
                    let (x, y) = chat_core::model::count(diff.old.as_deref().unwrap_or(""), &diff.new);
                    (a + x, d + y)
                });
                json!({
                    "kind": "tool", "index": index, "title": call.title, "tool": call.kind, "status": call.status,
                    "output": tail(&call.output, MAX_OUTPUT),
                    "files": call.diffs.iter().map(|d| project.relative(&d.path).display().to_string()).collect::<Vec<_>>(),
                    "adds": adds, "dels": dels,
                })
            }
            Block::Permission(perm) => json!({
                "kind": "permission", "index": index, "id": perm.id, "title": perm.title,
                "detail": tool(&perm.tool).map(|c| c.title.clone()),
                "tool": tool(&perm.tool).map(|c| c.kind),
                "answers": perm.answers.iter().map(|a| json!({"id": a.id, "name": a.name, "allow": a.allow})).collect::<Vec<_>>(),
                "chosen": perm.chosen,
            }),
            Block::Ask(ask) => ask_json(index, ask),
            Block::Notice(text) => json!({"kind": "notice", "index": index, "text": text}),
            Block::SignIn { agent, .. } => json!({"kind": "notice", "index": index, "text": format!("{agent} needs you to sign in on the {}.", chat_core::platform::COMPUTER)}),
            Block::TurnEnded { at, worked_ms } => json!({"kind": "ended", "index": index, "at": at, "worked_ms": worked_ms}),
            Block::Handoff { from, to, .. } => json!({"kind": "notice", "index": index, "text": format!("Handed off from {from} to {to}.")}),
        });
    }
    json!({
        "id": t.id,
        "project": project_key(project),
        "project_name": project.name,
        "cwd": project.path.as_deref().map(chat_core::model::tilde),
        "title": t.title.to_string(),
        "state": state_name(t.state),
        "agent": c.settings.agents.get(t.agent).map(|a| a.name.clone()),
        "settings": settings,
        "model": setting(Role::Model),
        "effort": setting(Role::Effort),
        "mode": setting(Role::Mode),
        "queued": t.queued.len(),
        "problem": t.problem,
        "truncated": start > 0,
        "blocks": blocks,
        "context": thread_context(c, p, i),
    })
}

/// What the Context page shows: the context window, the plan, the files the
/// agent touched, and the instruction files agents load.
fn thread_context(c: &Core, p: usize, i: usize) -> Value {
    let project = &c.projects[p];
    let t = &project.threads[i];
    let changes = t.changes();
    let files: Vec<Value> = t
        .files()
        .into_iter()
        .take(100)
        .map(|(path, touch)| {
            let change = changes.iter().find(|c| c.path == path);
            json!({
                "path": project.relative(&path).display().to_string(),
                "touch": match touch { Touch::Read => "read", Touch::Edited => "edited", Touch::Created => "created" },
                "adds": change.map(|c| c.adds),
                "dels": change.map(|c| c.dels),
            })
        })
        .collect();
    let instructions: Vec<Value> = c
        .instruction_files(project.id)
        .into_iter()
        .map(|(path, scope)| {
            let shown = project.path.as_deref().and_then(|root| path.strip_prefix(root).ok()).map_or_else(|| chat_core::model::tilde(&path), |rel| rel.display().to_string());
            json!({"path": shown, "scope": scope})
        })
        .collect();
    json!({
        "used": t.usage.map(|(used, _)| used),
        "size": t.usage.map(|(_, size)| size),
        "cost": t.cost.as_ref().map(|(amount, _)| amount),
        "currency": t.cost.as_ref().map(|(_, currency)| currency),
        "plan": t.plan.iter().map(|(step, text)| json!({
            "step": match step { Step::Done => "done", Step::Doing => "doing", Step::Todo => "todo" },
            "text": text,
        })).collect::<Vec<_>>(),
        "files": files,
        "instructions": instructions,
    })
}

/// A set of the agent's questions, with what each offers and, once done, the answers.
fn ask_json(index: usize, ask: &chat_core::model::Ask) -> Value {
    let questions: Vec<Value> = ask
        .questions
        .iter()
        .map(|q| {
            let (kind, choices, integer) = match &q.kind {
                QuestionKind::Single(c) => ("single", Some(c), false),
                QuestionKind::Multi(c) => ("multi", Some(c), false),
                QuestionKind::Text => ("text", None, false),
                QuestionKind::Yes => ("yes", None, false),
                QuestionKind::Number { integer } => ("number", None, *integer),
            };
            json!({
                "field": q.field, "title": q.title, "prompt": q.prompt, "kind": kind,
                "integer": integer, "required": q.required,
                "choices": choices.map(|c| c.iter().map(|c| json!({"value": c.value, "label": c.label, "description": c.description})).collect::<Vec<_>>()),
            })
        })
        .collect();
    let (answered, skipped) = match &ask.outcome {
        Some(AskOutcome::Answered(pairs)) => (Some(pairs.iter().map(|(q, a)| vec![q.clone(), a.clone()]).collect::<Vec<_>>()), false),
        Some(AskOutcome::Skipped) | Some(AskOutcome::Dismissed) => (None, true),
        None => (None, false),
    };
    json!({
        "kind": "ask", "index": index, "id": ask.id, "text": ask.message, "open": ask.outcome.is_none(),
        "questions": questions, "answered": answered, "skipped": skipped,
    })
}

/// One folder's git state for a phone: branch, how far ahead, and its staged
/// and unstaged files with their status letter and line counts.
fn repo_json(folder: &Path, snapshot: Result<chat_core::git::Snapshot, String>) -> Value {
    let name = chat_core::model::folder_name(folder);
    let snapshot = match snapshot {
        Ok(s) => s,
        Err(error) => return json!({"name": name, "error": error}),
    };
    let side = |staged: bool| -> Vec<Value> {
        snapshot
            .entries
            .iter()
            .filter(|e| if staged { e.staged() } else { e.unstaged() })
            .take(300)
            .map(|e| {
                let stat = e.stat(staged);
                json!({
                    "path": e.path.display().to_string(),
                    "status": (e.status(staged) as char).to_string(),
                    "adds": stat.map(|(a, _)| a),
                    "dels": stat.map(|(_, d)| d),
                })
            })
            .collect()
    };
    json!({
        "name": name,
        "branch": snapshot.branch,
        "upstream": snapshot.upstream,
        "ahead": snapshot.ahead,
        "staged": side(true),
        "unstaged": side(false),
    })
}

// ── Media a message names ───────────────────────────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Media {
    Image,
    Video,
}

/// What kind of picture a file makes, judged by its extension.
fn media_kind(path: &Path) -> Option<Media> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "ico" | "icns" | "heic" | "heif" | "avif" => Media::Image,
        "mp4" | "m4v" | "mov" | "mkv" | "webm" | "avi" => Media::Video,
        _ => return None,
    })
}

/// Where a path a message names points on this computer, when it's a picture
/// or a video: `file://`, `~/` and absolute paths as they are, relative ones in
/// the first of the thread's folders that has them.
fn media_path(written: &str, folders: &[PathBuf]) -> Option<PathBuf> {
    let written = written.trim_start_matches('<').trim_end_matches('>');
    if written.contains("://") && !written.starts_with("file://") {
        return None;
    }
    let written = written.strip_prefix("file://").map(|w| chat_core::paths::from_url_path(&w.replace("%20", " ")).to_string_lossy().into_owned()).unwrap_or_else(|| written.to_string());
    let path = PathBuf::from(&written);
    media_kind(&path)?;
    if let Some(rest) = written.strip_prefix("~/") {
        return Some(std::env::home_dir()?.join(rest));
    }
    if path.is_absolute() {
        return Some(path);
    }
    let candidates: Vec<PathBuf> = folders.iter().map(|f| f.join(&path)).collect();
    candidates.iter().find(|c| c.is_file()).or(candidates.first()).cloned()
}

/// What a phone asks for a file by: the same for the same file until it
/// changes, so the phone can keep what it fetched. Only files shared with a
/// connection can be fetched by it, so the token needn't be secret.
fn media_token(path: &Path, meta: Option<&std::fs::Metadata>) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(path.as_os_str().as_encoded_bytes());
    if let Some(m) = meta {
        h.update(m.len().to_le_bytes());
        if let Ok(at) = m.modified().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).map_err(std::io::Error::other)) {
            h.update(at.as_nanos().to_le_bytes());
        }
    }
    hex::encode(&h.finalize()[..16])
}

/// Every file a message points at, as written: image and link targets, the
/// paths of mentions, and paths named in its prose or code spans. Not yet
/// resolved, so relative ones are still relative. (The GPUI transcript's
/// `md::mentioned_paths`.)
fn mentioned_paths(text: &str) -> Vec<String> {
    use markdown::mdast::Node;
    fn walk(nodes: &[Node], out: &mut Vec<String>) {
        for n in nodes {
            match n {
                Node::Text(t) => out.extend(path_spans(&t.value).into_iter().map(|r| t.value[r].to_string())),
                Node::InlineCode(c) => match spaced_path(&c.value) {
                    Some(path) => out.push(path.to_string()),
                    None => out.extend(path_spans(&c.value).into_iter().map(|r| c.value[r].to_string())),
                },
                Node::Image(i) => out.push(i.url.clone()),
                Node::Link(l) if l.url.starts_with("chip:") => {
                    if let Some(sent) = l.url.split_once('|').map(|(_, s)| s) {
                        out.push(sent.trim_start_matches('@').to_string());
                    }
                }
                Node::Link(l) => {
                    out.push(l.url.clone());
                    walk(&l.children, out);
                }
                other => {
                    if let Some(children) = other.children() {
                        walk(children, out);
                    }
                }
            }
        }
    }
    let Ok(root) = markdown::to_mdast(&chat_core::agent::bracket_spaced_paths(text), &markdown::ParseOptions::gfm()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    walk(root.children().map(Vec::as_slice).unwrap_or_default(), &mut out);
    let mut seen = HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// Where `s` names files or folders in plain text: `src/x.rs`, `src/x.rs:12`,
/// `./out/a.webm`, `/Users/me/notes`, `~/Downloads/a.png`. Relative paths need
/// a folder and an extension, so prose like "and/or" stays text.
fn path_spans(s: &str) -> Vec<std::ops::Range<usize>> {
    let mut spans = Vec::new();
    let mut start = None;
    for (i, ch) in s.char_indices().chain(std::iter::once((s.len(), ' '))) {
        match (ch.is_whitespace(), start) {
            (false, None) => start = Some(i),
            (true, Some(from)) => {
                start = None;
                let word = &s[from..i];
                let lead = word.len() - word.trim_start_matches(['(', '[', '<', '"', '\'', '`']).len();
                let word = word[lead..].trim_end_matches([')', ']', '>', '"', '\'', '`', '.', ',', ';', ':', '!', '?']);
                if is_path(word) {
                    spans.push(from + lead..from + lead + word.len());
                }
            }
            _ => {}
        }
    }
    spans
}

/// A code span that is one absolute path with spaces in it. Prose splits
/// paths at spaces, but a code span holding nothing else is the path whole.
/// Only absolute or `~/` ones that exist.
fn spaced_path(code: &str) -> Option<&str> {
    let path = code.trim();
    let spaced = path.contains(' ') && !path.contains(['\n', '\t']) && !path.contains("  ");
    if !spaced || !(path.starts_with('/') || path.starts_with("~/")) || !is_path(&path.replace(' ', "_")) {
        return None;
    }
    let file = match path.strip_prefix("~/") {
        Some(rest) => Path::new(&std::env::var_os("HOME")?).join(rest),
        None => PathBuf::from(path),
    };
    file.exists().then_some(path)
}

fn is_path(word: &str) -> bool {
    if word.contains("://") || !word.contains('/') {
        return false;
    }
    // A trailing `:12`, `:12:3` or `:12-20`.
    let mut path = word;
    for _ in 0..2 {
        match path.rsplit_once(':') {
            Some((head, tail)) if !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit() || b == b'-') => path = head,
            _ => break,
        }
    }
    if !path.chars().all(|c| c.is_alphanumeric() || "/._-~@+".contains(c)) || path.contains("//") {
        return false;
    }
    let parts = path.split('/').filter(|p| !p.is_empty()).count();
    if path.starts_with('/') || path.starts_with("~/") {
        return parts >= 2;
    }
    let first = path.chars().next().unwrap_or(' ');
    let named = path.rsplit('/').next().and_then(|name| name.rsplit_once('.')).is_some_and(|(stem, ext)| {
        !stem.is_empty() && (1..=10).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) && ext.chars().any(|c| c.is_ascii_alphabetic())
    });
    parts >= 2 && (first.is_alphanumeric() || first == '.' || first == '_') && (named || path.starts_with("./") || path.starts_with("../"))
}

// ── Commands ────────────────────────────────────────────────────────────────

#[tauri::command]
pub fn remote_view(remote: State<'_, Remote>) -> RemoteView {
    remote.view()
}

#[tauri::command]
pub fn remote_set_enabled(remote: State<'_, Remote>, on: bool) {
    remote.set_enabled(on)
}

#[tauri::command]
pub fn remote_pair(remote: State<'_, Remote>) {
    remote.start_pairing()
}

/// `all`: Cancel was chosen; otherwise the popover closed, which ends a
/// pairing no phone has asked to join yet.
#[tauri::command]
pub fn remote_cancel_pairing(remote: State<'_, Remote>, all: bool) {
    remote.cancel_pairing(!all)
}

#[tauri::command]
pub fn remote_answer_pairing(remote: State<'_, Remote>, accept: bool) {
    remote.end_pairing(accept)
}

#[tauri::command]
pub fn remote_remove_device(remote: State<'_, Remote>, id: String) {
    remote.remove_device(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_paths_resolve_in_the_threads_folders() {
        let base = std::env::temp_dir().join(format!("chat-media-paths-{}", std::process::id()));
        let (a, b) = (base.join("a"), base.join("b"));
        std::fs::create_dir_all(b.join("out")).unwrap();
        std::fs::create_dir_all(&a).unwrap();
        std::fs::write(b.join("out/demo.webm"), b"x").unwrap();
        let folders = [a.clone(), b.clone()];
        assert_eq!(media_path("out/demo.webm", &folders), Some(b.join("out/demo.webm")), "the folder that has it");
        assert_eq!(media_path("out/gone.mp4", &folders), Some(a.join("out/gone.mp4")), "else the first, to say it's gone");
        if cfg!(windows) {
            assert_eq!(media_path("file:///C:/tmp/My%20Shot.png", &folders), Some(PathBuf::from(r"C:\tmp\My Shot.png")));
        } else {
            assert_eq!(media_path("file:///tmp/My%20Shot.png", &folders), Some(PathBuf::from("/tmp/My Shot.png")));
        }
        assert_eq!(media_path("<~/Movies/a.mov>", &folders), std::env::home_dir().map(|h| h.join("Movies/a.mov")));
        assert_eq!(media_path("src/main.rs", &folders), None, "not media");
        assert_eq!(media_path("https://x.dev/a.png", &folders), None, "not on this computer");
        std::fs::remove_dir_all(&base).ok();
    }

    #[test]
    fn tokens_change_with_the_file() {
        let path = std::env::temp_dir().join(format!("chat-media-token-{}.png", std::process::id()));
        std::fs::write(&path, b"one").unwrap();
        let first = media_token(&path, std::fs::metadata(&path).ok().as_ref());
        assert_eq!(first, media_token(&path, std::fs::metadata(&path).ok().as_ref()), "stable");
        std::fs::write(&path, b"three").unwrap();
        assert_ne!(first, media_token(&path, std::fs::metadata(&path).ok().as_ref()), "a new version, a new token");
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn finds_the_media_a_message_names() {
        let found = mentioned_paths("Here: ![shot](out/a.png), see `src/main.rs:3` and [clip](<file:///tmp/b.mov>) or [x](<chip:i.svg|@docs/c.webp>).");
        for want in ["out/a.png", "src/main.rs:3", "file:///tmp/b.mov", "docs/c.webp"] {
            assert!(found.iter().any(|f| f == want), "{want} in {found:?}");
        }
    }

    #[test]
    fn draws_the_qr_code() {
        let svg = qr_svg("chat-remote://pair?mac=m&secret=s&name=Mac");
        assert!(svg.starts_with("<svg") && svg.contains("h1v1h-1z"));
    }
}
