//! The workspace's language servers: one per server and project root, started
//! the first time a file it serves opens in an editor and kept while files of
//! it are open (and ten minutes after). Editors send their text as it changes;
//! requests come in UTF-16 positions, as the interface counts, and go back the
//! same way whatever the server counts in. What the servers are up to is
//! pushed as `lsp_servers`; each server's log as `lsp_log:{key}`.
use crate::emit::Emit;
use chat_core::lsp::{self, Client, Encoding, Incoming, Server, ServerSpec, Status, position};
use futures::StreamExt;
use lsp_types::{
    DocumentHighlightKind, DocumentHighlightParams, DocumentSymbolParams, DocumentSymbolResponse, GotoDefinitionParams, GotoDefinitionResponse,
    HoverContents, HoverParams, MarkedString, MarkupKind, OneOf, Position, Range as LspRange, ReferenceContext, ReferenceParams,
    TextDocumentIdentifier, TextDocumentPositionParams, WorkspaceSymbolParams, WorkspaceSymbolResponse,
    request::{DocumentHighlightRequest, DocumentSymbolRequest, GotoDefinition, HoverRequest, Initialize, References, WorkspaceSymbolRequest},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};
use tokio::runtime::Handle;

/// How long a server with no open files is kept, in case one opens again.
pub const IDLE: Duration = Duration::from_secs(10 * 60);
/// Lines kept per server's log.
pub const LOG_LINES: usize = 5000;
/// How often memory is read while servers run.
const SAMPLE_EVERY: Duration = Duration::from_secs(2);
/// Pushes go out at most this often.
const FRAME: Duration = Duration::from_millis(50);

pub const SERVERS_EVENT: &str = "lsp_servers";

/// A server across restarts: its name and where it's rooted.
pub type Key = (String, PathBuf);

/// The name a server's log is pushed under: event names can't hold a path.
pub fn log_key(key: &Key) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(format!("{}\0{}", key.0, key.1.display()).as_bytes());
    hex::encode(&digest[..8])
}

/// What the app knows that the servers need: the user's server entries and
/// every project's folders (a file is rooted in the project it's under).
pub type Context = Arc<dyn Fn() -> (Vec<ServerSpec>, Vec<PathBuf>) + Send + Sync>;

/// A place as the interface counts: 0-based line, UTF-16 character.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct At {
    pub line: u32,
    pub character: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Span {
    pub start: At,
    pub end: At,
}

/// A place a server pointed to, with its line's text for a list of them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Place {
    pub path: PathBuf,
    pub range: Span,
    pub text: String,
}

/// Where a symbol is used in its file, as the editor marks it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Highlight {
    pub from: At,
    pub to: At,
    pub write: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Symbol {
    pub name: String,
    /// LSP's `SymbolKind` number.
    pub kind: u32,
    pub container: Option<String>,
    pub path: PathBuf,
    pub range: Span,
}

/// What `#` or `@` found: the symbols, which servers are still on their way
/// ("rust-analyzer · Indexing 40%"), and what failed.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Symbols {
    pub symbols: Vec<Symbol>,
    /// How many ready servers were asked.
    pub asked: usize,
    pub pending: Vec<String>,
    pub errors: Vec<String>,
}

/// A server as the rail's menu and the file headers show it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ServerView {
    pub id: u64,
    pub name: String,
    pub command: String,
    pub root: PathBuf,
    /// The root's folder name, as the menu heads it.
    pub folder: String,
    pub status: Status,
    /// What it's busy with, while ready.
    pub busy: Option<String>,
    pub memory: Option<u64>,
    /// Why it's missing or failed, when there's more to say.
    pub note: Option<String>,
    /// How to install it yourself.
    pub hint: Option<&'static str>,
    /// Chat installed it, so Chat can update it.
    pub managed: bool,
    /// Its log's key: `lsp_log:{log}`, and `lsp_log` to read it.
    pub log: String,
    /// The files it has open.
    pub documents: Vec<PathBuf>,
}

#[derive(Clone)]
pub struct Lsp(Arc<Inner>);

struct Inner {
    emit: Arc<dyn Emit>,
    rt: Handle,
    context: Context,
    state: Mutex<State>,
    kick: tokio::sync::Notify,
}

#[derive(Default)]
struct State {
    next: u64,
    servers: HashMap<u64, Server>,
    /// Files reached by going to a definition, and the server that found them:
    /// a crate's sources or `node_modules` are read by the project's server.
    adopted: HashMap<PathBuf, u64>,
    logs: HashMap<Key, VecDeque<String>>,
    /// Lines logged since the last push, by log key.
    fresh: HashMap<String, Vec<String>>,
    /// Counts each server's idle timers, so a file opened since calls one off.
    idle: HashMap<u64, u64>,
    /// How many views hold each file open (a file tab and its diffs), so the
    /// last to close closes it and a diff's open doesn't replace an editor's text.
    holds: HashMap<PathBuf, usize>,
    dirty: bool,
    sampling: bool,
    /// Shut down on the way out: nothing starts again.
    closed: bool,
}

fn folder(root: &Path) -> String {
    root.file_name().map_or_else(|| root.display().to_string(), |n| n.to_string_lossy().into_owned())
}

fn key_of(server: &Server) -> Key {
    (server.spec.name.clone(), server.root.clone())
}

fn read_text(path: &Path) -> Option<String> {
    let size = std::fs::metadata(path).ok()?.len();
    (size <= crate::files::MAX_FILE).then(|| std::fs::read_to_string(path).ok()).flatten()
}

/// A UTF-16 place in `text` as the server counts it.
pub fn to_server(text: &str, at: At, encoding: Encoding) -> Option<Position> {
    let line = position::line(text, at.line as usize)?;
    let byte = position::from_column(line, at.character, Encoding::Utf16);
    Some(Position::new(at.line, position::to_column(line, byte, encoding)))
}

/// A server's place in `text` as UTF-16; past the end, the end of its line.
pub fn from_server(text: &str, at: Position, encoding: Encoding) -> At {
    match position::line(text, at.line as usize) {
        Some(line) => {
            let byte = position::from_column(line, at.character, encoding);
            At { line: at.line, character: position::to_column(line, byte, Encoding::Utf16) }
        }
        None => At { line: at.line, character: at.character },
    }
}

fn span(text: Option<&str>, range: LspRange, encoding: Encoding) -> Span {
    match text {
        Some(t) => Span { start: from_server(t, range.start, encoding), end: from_server(t, range.end, encoding) },
        // Without the text there's no telling; UTF-16 is right for most.
        None => Span { start: At { line: range.start.line, character: range.start.character }, end: At { line: range.end.line, character: range.end.character } },
    }
}

/// A hover's contents as Markdown, code in fences.
pub fn hover_markdown(contents: HoverContents) -> Option<String> {
    let part = |m: MarkedString| match m {
        MarkedString::String(s) => s,
        MarkedString::LanguageString(l) => format!("```{}\n{}\n```", l.language, l.value),
    };
    let text = match contents {
        HoverContents::Scalar(m) => part(m),
        HoverContents::Array(parts) => parts.into_iter().map(part).collect::<Vec<_>>().join("\n\n"),
        HoverContents::Markup(m) => match m.kind {
            MarkupKind::Markdown => m.value,
            MarkupKind::PlainText => format!("```\n{}\n```", m.value),
        },
    };
    (!text.trim().is_empty()).then_some(text)
}

fn definitions(found: Option<GotoDefinitionResponse>) -> Vec<(PathBuf, LspRange)> {
    let one = |l: lsp_types::Location| lsp::path(&l.uri).map(|p| (p, l.range));
    match found {
        None => Vec::new(),
        Some(GotoDefinitionResponse::Scalar(l)) => one(l).into_iter().collect(),
        Some(GotoDefinitionResponse::Array(ls)) => ls.into_iter().filter_map(one).collect(),
        Some(GotoDefinitionResponse::Link(ls)) => ls.into_iter().filter_map(|l| lsp::path(&l.target_uri).map(|p| (p, l.target_selection_range))).collect(),
    }
}

/// Symbols named exactly `word`, from a fuzzy workspace search.
fn named(found: Option<WorkspaceSymbolResponse>, word: &str) -> Vec<(PathBuf, LspRange)> {
    flat_workspace(found).into_iter().filter(|s| s.0 == word).map(|s| (s.3, s.4)).collect()
}

type RawSymbol = (String, u32, Option<String>, PathBuf, LspRange);

fn kind_number(kind: lsp_types::SymbolKind) -> u32 {
    serde_json::to_value(kind).ok().and_then(|v| v.as_u64()).unwrap_or(0) as u32
}

fn flat_workspace(found: Option<WorkspaceSymbolResponse>) -> Vec<RawSymbol> {
    match found {
        None => Vec::new(),
        Some(WorkspaceSymbolResponse::Flat(symbols)) => symbols
            .into_iter()
            .filter_map(|s| Some((s.name, kind_number(s.kind), s.container_name, lsp::path(&s.location.uri)?, s.location.range)))
            .collect(),
        Some(WorkspaceSymbolResponse::Nested(symbols)) => symbols
            .into_iter()
            .filter_map(|s| {
                // A symbol without a range has to be resolved first; its file's top will do.
                let (uri, range) = match s.location {
                    OneOf::Left(l) => (l.uri, l.range),
                    OneOf::Right(l) => (l.uri, LspRange::default()),
                };
                Some((s.name, kind_number(s.kind), s.container_name, lsp::path(&uri)?, range))
            })
            .collect(),
    }
}

/// A file's symbols in the order they appear, nested ones named by what holds them.
fn flat_document(path: &Path, found: Option<DocumentSymbolResponse>) -> Vec<RawSymbol> {
    fn walk(path: &Path, container: Option<&str>, symbols: Vec<lsp_types::DocumentSymbol>, out: &mut Vec<RawSymbol>) {
        for s in symbols {
            out.push((s.name.clone(), kind_number(s.kind), container.map(str::to_string), path.to_path_buf(), s.selection_range));
            if let Some(children) = s.children {
                walk(path, Some(&s.name), children, out);
            }
        }
    }
    let mut out = Vec::new();
    match found {
        None => {}
        Some(DocumentSymbolResponse::Flat(symbols)) => {
            out = symbols.into_iter().map(|s| (s.name, kind_number(s.kind), s.container_name, path.to_path_buf(), s.location.range)).collect();
        }
        Some(DocumentSymbolResponse::Nested(symbols)) => walk(path, None, symbols, &mut out),
    }
    out.sort_by_key(|s| (s.4.start.line, s.4.start.character));
    out
}

/// The resident memory of `pid` and everything it started, from a
/// `pid ppid rss` table (kilobytes), in bytes. A TypeScript server's real
/// work is in the `tsserver` it starts.
pub fn tree_rss(table: &str, pid: u32) -> Option<u64> {
    let rows: Vec<(u32, u32, u64)> = table
        .lines()
        .filter_map(|l| {
            let mut f = l.split_whitespace().map(str::parse::<u64>);
            Some((f.next()?.ok()? as u32, f.next()?.ok()? as u32, f.next()?.ok()?))
        })
        .collect();
    rows.iter().any(|r| r.0 == pid).then_some(())?;
    let mut total = 0;
    let mut stack = vec![pid];
    while let Some(p) = stack.pop() {
        for (child, parent, kb) in &rows {
            if *child == p {
                total += kb * 1024;
            }
            if *parent == p && *child != p {
                stack.push(*child);
            }
        }
    }
    Some(total)
}

/// A request's target: the server, where it's asked about, and how it counts.
struct Target {
    id: u64,
    client: Arc<Client>,
    path: PathBuf,
    position: Position,
    encoding: Encoding,
}
impl Target {
    fn at(&self) -> Option<TextDocumentPositionParams> {
        Some(TextDocumentPositionParams { text_document: TextDocumentIdentifier { uri: lsp::uri(&self.path)? }, position: self.position })
    }
}

impl Lsp {
    pub fn new(emit: Arc<dyn Emit>, rt: Handle, context: Context) -> Self {
        let lsp = Self(Arc::new(Inner { emit, rt, context, state: Mutex::default(), kick: tokio::sync::Notify::new() }));
        // Kept for the app's life, as the servers are.
        let this = lsp.clone();
        lsp.0.rt.spawn(async move {
            loop {
                this.0.kick.notified().await;
                tokio::time::sleep(FRAME).await;
                this.push();
            }
        });
        lsp
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Something shown changed: push it soon.
    fn changed(&self, st: &mut State) {
        st.dirty = true;
        self.0.kick.notify_one();
    }

    fn push(&self) {
        let (servers, fresh) = {
            let mut st = self.lock();
            let servers = std::mem::take(&mut st.dirty).then(|| views(&st));
            (servers, std::mem::take(&mut st.fresh))
        };
        if let Some(servers) = servers {
            self.0.emit.emit(SERVERS_EVENT, serde_json::to_value(servers).unwrap_or_default());
        }
        for (key, lines) in fresh {
            self.0.emit.emit(&format!("lsp_log:{key}"), serde_json::to_value(lines).unwrap_or_default());
        }
    }

    fn log(&self, st: &mut State, key: &Key, line: impl AsRef<str>) {
        let stamp = chrono::Local::now().format("%H:%M:%S%.3f");
        let lines = st.logs.entry(key.clone()).or_default();
        let mut added = Vec::new();
        for part in line.as_ref().lines() {
            let line = format!("{stamp}  {part}");
            lines.push_back(line.clone());
            added.push(line);
        }
        while lines.len() > LOG_LINES {
            lines.pop_front();
        }
        let fresh = st.fresh.entry(log_key(key)).or_default();
        fresh.extend(added);
        // A flood between pushes keeps only what the log would.
        if fresh.len() > LOG_LINES {
            fresh.drain(..fresh.len() - LOG_LINES);
        }
        self.0.kick.notify_one();
    }

    // ── Servers for files ───────────────────────────────────────────────────

    /// The server for `path`, starting one if none that serves it is running.
    fn server_for(&self, st: &mut State, path: &Path, env: Option<&str>) -> Option<u64> {
        let language = lsp::language_id(path)?;
        let (user, projects) = (self.0.context)();
        let specs: Vec<ServerSpec> = ServerSpec::merged(&user).into_iter().filter(|s| s.languages.iter().any(|l| l == language)).collect();
        if specs.is_empty() || st.closed {
            return None;
        }
        if let Some(&id) = st.adopted.get(path)
            && st.servers.get(&id).is_some_and(|s| matches!(s.status, Status::Starting | Status::Ready | Status::Stopped | Status::Installing))
        {
            return Some(id);
        }
        let serves = |s: &Server| specs.iter().any(|spec| spec.name == s.spec.name) && path.starts_with(&s.root);
        let existing = st.servers.iter().filter(|(_, s)| serves(s)).max_by_key(|(_, s)| s.root.as_os_str().len()).map(|(id, s)| (*id, s.status.clone()));
        // Missing or crashed: look again, in case it's been installed since or
        // crashed by chance, and hand the new one the files the old one had.
        // One stopped on purpose stays stopped.
        let orphans: Vec<PathBuf> = match existing {
            Some((id, Status::Starting | Status::Ready | Status::Stopped | Status::Installing)) => return Some(id),
            Some((id, _)) => st.servers.remove(&id).map(|s| s.documents().cloned().collect()).unwrap_or_default(),
            None => Vec::new(),
        };
        // One that's there already, on PATH or installed by Chat; else the
        // first Chat can install; else the first, to say it's missing.
        let ready = specs.iter().find(|s| lsp::install::locate(s, env).is_some());
        let installable = specs.iter().find(|s| lsp::install::missing(s, env).is_none());
        let spec = ready.or(installable).unwrap_or(&specs[0]).clone();
        let root = lsp::root_for(path, &spec.roots, &projects);
        Some(self.start(st, spec, root, orphans, env))
    }

    /// Start `spec` at `root` and open `files` on it. A command that isn't
    /// installed, or won't start, leaves a server that says so.
    fn start(&self, st: &mut State, spec: ServerSpec, root: PathBuf, files: Vec<PathBuf>, env: Option<&str>) -> u64 {
        let id = st.next;
        st.next += 1;
        let command = lsp::install::locate(&spec, env).filter(|_| !lsp::install::needs_install(&spec, &root, env));
        let key = (spec.name.clone(), root.clone());
        // Started with what it needs to know about this project (where
        // TypeScript is); kept apart from the spec, which restarts reuse.
        let mut started = spec.clone();
        started.options = lsp::install::options(&spec, &root);
        let mut server = match command {
            None => match lsp::install::missing(&spec, env) {
                // Not there, but Chat can install it: do, then start it.
                None => {
                    self.log(st, &key, format!("{} isn't installed; installing it", spec.name));
                    self.install(id, spec.clone(), false, env.map(str::to_string));
                    Server::new(spec, root, Status::Installing, None)
                }
                Some(why) => {
                    self.log(st, &key, format!("{} isn't installed: {why}", spec.name));
                    let mut server = Server::new(spec, root, Status::NotFound, None);
                    server.note = Some(why);
                    server
                }
            },
            Some(command) => match Client::spawn(&command.to_string_lossy(), &spec.args, &root, env) {
                Ok((client, incoming)) => {
                    self.log(st, &key, format!("started {} in {}", command.display(), root.display()));
                    if let Some(options) = &started.options {
                        self.log(st, &key, format!("with options {options}"));
                    }
                    self.listen(id, &started, &root, &client, incoming);
                    Server::new(spec, root, Status::Starting, Some(client))
                }
                Err(e) => {
                    self.log(st, &key, format!("{e:#}"));
                    Server::new(spec, root, Status::Failed(format!("{e:#}")), None)
                }
            },
        };
        for path in files {
            if let (Some(language), Some(text)) = (lsp::language_id(&path), read_text(&path)) {
                server.open(&path, language, text);
            }
        }
        st.servers.insert(id, server);
        self.changed(st);
        self.sample_memory(st);
        id
    }

    /// Install a server off the async threads, logging what the installer
    /// says, then start it on the files opened in the meantime.
    fn install(&self, id: u64, spec: ServerSpec, latest: bool, env: Option<String>) {
        let this = self.clone();
        self.0.rt.spawn(async move {
            let job = spec.clone();
            let path = env.clone();
            let outcome = tokio::task::spawn_blocking(move || lsp::install::install(&job, path.as_deref(), latest)).await;
            let Ok(outcome) = outcome else { return };
            let mut st = this.lock();
            let Some(server) = st.servers.get_mut(&id).filter(|s| s.status == Status::Installing) else {
                // Closed or restarted meanwhile; the install is kept for next time.
                return;
            };
            let key = key_of(server);
            match outcome.result {
                Ok(_) => {
                    let (root, files): (PathBuf, Vec<PathBuf>) = (server.root.clone(), server.documents().cloned().collect());
                    st.servers.remove(&id);
                    for line in outcome.output {
                        this.log(&mut st, &key, line);
                    }
                    let new = this.start(&mut st, spec, root, files, env.as_deref());
                    for owner in st.adopted.values_mut() {
                        if *owner == id {
                            *owner = new;
                        }
                    }
                    // Installed, yet still not runnable: say so, rather than
                    // install it again and again.
                    if let Some(server) = st.servers.get_mut(&new).filter(|s| s.status == Status::Installing) {
                        server.status = Status::Failed("Installed, but it still can't run. See its log in the ⚡ menu.".into());
                    }
                }
                Err(why) => {
                    server.status = Status::Failed(format!("Couldn't install it: {why}"));
                    for line in outcome.output {
                        this.log(&mut st, &key, line);
                    }
                    this.log(&mut st, &key, format!("couldn't install: {why}"));
                }
            }
            this.changed(&mut st);
        });
    }

    /// Initialize a server that just started, and keep up with what it says.
    fn listen(&self, id: u64, spec: &ServerSpec, root: &Path, client: &Arc<Client>, mut incoming: futures::channel::mpsc::UnboundedReceiver<Incoming>) {
        let init = client.call::<Initialize>(lsp::initialize_params(spec, root));
        let this = self.clone();
        self.0.rt.spawn(async move {
            let result = init.await;
            let mut st = this.lock();
            let Some(server) = st.servers.get_mut(&id) else { return };
            if server.status != Status::Starting {
                return;
            }
            match result {
                Ok(result) => server.ready(result),
                Err(e) => server.failed(format!("{e:#}")),
            }
            this.changed(&mut st);
        });
        let this = self.clone();
        self.0.rt.spawn(async move {
            while let Some(event) = incoming.next().await {
                let mut st = this.lock();
                let Some(server) = st.servers.get_mut(&id) else { break };
                match event {
                    Incoming::Log(line) => {
                        let key = key_of(server);
                        this.log(&mut st, &key, line);
                    }
                    Incoming::Notification { method, params } => {
                        if server.notified(&method, params) {
                            this.changed(&mut st);
                        }
                    }
                    Incoming::Exited(why) => {
                        let key = key_of(server);
                        server.failed(why.clone());
                        this.log(&mut st, &key, why);
                        this.changed(&mut st);
                        break;
                    }
                }
            }
        });
    }

    /// A file opened in an editor: tell its server, starting one if need be.
    /// `text` is what the editor shows; without it, what's on disk.
    pub fn open(&self, path: &Path, text: Option<String>) {
        let Some(language) = lsp::language_id(path) else { return };
        {
            let mut st = self.lock();
            *st.holds.entry(path.to_path_buf()).or_default() += 1;
            // Already open without text of its own: an editor's copy stays.
            if text.is_none() && st.servers.values().any(|s| s.has(path)) {
                return;
            }
        }
        let Some(text) = text.or_else(|| read_text(path)) else { return };
        let env = chat_core::agent::shell_path();
        let mut st = self.lock();
        if let Some(id) = self.server_for(&mut st, path, env.as_deref())
            && let Some(server) = st.servers.get_mut(&id)
        {
            server.open(path, language, text);
            *st.idle.entry(id).or_default() += 1;
            self.changed(&mut st);
        }
    }

    /// The editor's text now; servers hear only if it changed.
    pub fn change(&self, path: &Path, text: String) {
        let mut st = self.lock();
        for server in st.servers.values_mut().filter(|s| s.has(path)) {
            server.update(path, text.clone());
        }
    }

    pub fn close(&self, path: &Path) {
        let mut st = self.lock();
        match st.holds.get_mut(path) {
            Some(n) if *n > 1 => return *n -= 1,
            _ => drop(st.holds.remove(path)),
        }
        st.adopted.remove(path);
        let mut idle = Vec::new();
        for (id, server) in st.servers.iter_mut() {
            if server.has(path) {
                server.close(path);
                if server.documents().next().is_none() {
                    idle.push(*id);
                }
            }
        }
        for id in idle {
            if st.servers.get(&id).is_some_and(|s| s.client.is_none() && s.status != Status::Installing) {
                // Nothing running to keep: a missing or stopped server is looked for again later.
                st.servers.remove(&id);
                continue;
            }
            // Kept a while: indexing a project again is slow.
            let ticket = *st.idle.entry(id).and_modify(|n| *n += 1).or_default();
            let this = self.clone();
            self.0.rt.spawn(async move {
                tokio::time::sleep(IDLE).await;
                let mut st = this.lock();
                if st.idle.get(&id) == Some(&ticket)
                    && st.servers.get(&id).is_some_and(|s| s.documents().next().is_none())
                    && let Some(mut server) = st.servers.remove(&id)
                {
                    let key = key_of(&server);
                    server.stop();
                    this.log(&mut st, &key, "— idle, stopped —");
                    this.changed(&mut st);
                }
            });
        }
        self.changed(&mut st);
    }

    /// Stop every server, on the way out.
    pub fn shutdown(&self) {
        let mut st = self.lock();
        st.closed = true;
        for server in st.servers.values_mut() {
            if let Some(client) = server.client.take() {
                client.kill();
            }
        }
    }

    pub fn servers(&self) -> Vec<ServerView> {
        views(&self.lock())
    }

    /// A server's log, by name and root, and the key its new lines come under.
    pub fn log_of(&self, name: &str, root: &Path) -> (String, Vec<String>) {
        let key = (name.to_string(), root.to_path_buf());
        let lines = self.lock().logs.get(&key).map(|l| l.iter().cloned().collect()).unwrap_or_default();
        (log_key(&key), lines)
    }

    // ── Requests ────────────────────────────────────────────────────────────

    /// The ready server reading `path`, and where `at` is in its copy.
    fn target(&self, st: &State, path: &Path, at: At) -> Option<Target> {
        let (id, server) = st.servers.iter().find(|(_, s)| s.is_ready() && s.has(path))?;
        let doc = server.text(path)?;
        let position = to_server(doc, at, server.encoding)?;
        Some(Target { id: *id, client: server.client.clone()?, path: path.to_path_buf(), position, encoding: server.encoding })
    }

    /// Why `path` can't be looked up, in a few words, as the notice says it.
    fn why_not(st: &State, path: &Path) -> String {
        match st.servers.values().find(|s| s.has(path)) {
            Some(server) => badge(server).0,
            None => "No language server for this file".into(),
        }
    }

    /// Places found by a server, in UTF-16, each with its line; the files
    /// are remembered as read by that server.
    fn places(&self, id: u64, encoding: Encoding, found: Vec<(PathBuf, LspRange)>) -> Vec<Place> {
        let found = lsp::unique(found);
        let mut texts: HashMap<PathBuf, Option<String>> = HashMap::new();
        let mut st = self.lock();
        let open = |st: &State, p: &Path| st.servers.get(&id).and_then(|s| s.text(p).map(str::to_string));
        let out = found
            .into_iter()
            .map(|(path, range)| {
                let text = texts.entry(path.clone()).or_insert_with(|| open(&st, &path).or_else(|| read_text(&path)));
                let line = text.as_deref().and_then(|t| position::line(t, range.start.line as usize)).unwrap_or("").trim().to_string();
                Place { range: span(text.as_deref(), range, encoding), text: line, path }
            })
            .collect::<Vec<_>>();
        adopt(&mut st, id, out.iter().map(|p| p.path.clone()));
        out
    }

    /// Where the symbol at `at` in `path` is defined. Without a place the
    /// server knows (a diff's removed line), `word` is looked up by name.
    pub async fn definition(&self, path: &Path, at: At, word: Option<String>) -> Result<Vec<Place>, String> {
        let (target, fallback) = {
            let st = self.lock();
            let target = self.target(&st, path, at);
            let fallback = st.servers.iter().find(|(_, s)| s.is_ready() && s.has(path)).and_then(|(id, s)| Some((*id, s.client.clone()?, s.encoding)));
            if target.is_none() && (fallback.is_none() || word.is_none()) {
                return Err(Self::why_not(&st, path));
            }
            (target, fallback)
        };
        if let Some(target) = target {
            let params = GotoDefinitionParams { text_document_position_params: target.at().ok_or("not a file")?, work_done_progress_params: Default::default(), partial_result_params: Default::default() };
            let found = target.client.call::<GotoDefinition>(params).await.map_err(|e| format!("{e:#}"))?;
            return Ok(self.places(target.id, target.encoding, definitions(found)));
        }
        let (id, client, encoding) = fallback.ok_or("No language server for this file")?;
        let word = word.unwrap_or_default();
        let params = WorkspaceSymbolParams { query: word.clone(), work_done_progress_params: Default::default(), partial_result_params: Default::default() };
        let found = client.call::<WorkspaceSymbolRequest>(params).await.map_err(|e| format!("{e:#}"))?;
        Ok(self.places(id, encoding, named(found, &word)))
    }

    pub async fn references(&self, path: &Path, at: At) -> Result<Vec<Place>, String> {
        let target = {
            let st = self.lock();
            self.target(&st, path, at).ok_or_else(|| Self::why_not(&st, path))?
        };
        let params = ReferenceParams {
            text_document_position: target.at().ok_or("not a file")?,
            context: ReferenceContext { include_declaration: true },
            work_done_progress_params: Default::default(),
            partial_result_params: Default::default(),
        };
        let found = target.client.call::<References>(params).await.map_err(|e| format!("{e:#}"))?;
        let found = found.unwrap_or_default().into_iter().filter_map(|l| lsp::path(&l.uri).map(|p| (p, l.range))).collect();
        Ok(self.places(target.id, target.encoding, found))
    }

    /// Whether a server reading `path` is ready to be asked.
    pub fn navigable(&self, path: &Path) -> bool {
        self.lock().servers.values().any(|s| s.is_ready() && s.has(path))
    }

    pub async fn hover(&self, path: &Path, at: At) -> Option<String> {
        let target = self.target(&self.lock(), path, at)?;
        let params = HoverParams { text_document_position_params: target.at()?, work_done_progress_params: Default::default() };
        let hover = target.client.call::<HoverRequest>(params).await.ok()??;
        hover_markdown(hover.contents)
    }

    /// Where the symbol at `at` is used in its own file.
    pub async fn highlights(&self, path: &Path, at: At) -> Option<Vec<Highlight>> {
        let target = self.target(&self.lock(), path, at)?;
        let params = DocumentHighlightParams { text_document_position_params: target.at()?, work_done_progress_params: Default::default(), partial_result_params: Default::default() };
        let found = target.client.call::<DocumentHighlightRequest>(params).await.ok()??;
        let st = self.lock();
        let text = st.servers.get(&target.id)?.text(path)?;
        Some(
            found
                .into_iter()
                .map(|h| {
                    let s = span(Some(text), h.range, target.encoding);
                    Highlight { from: s.start, to: s.end, write: h.kind == Some(DocumentHighlightKind::WRITE) }
                })
                .collect(),
        )
    }

    /// The servers `@` or `#` asks: the ready one with `file` open, else every
    /// ready one working in `roots`; and what those on their way are doing.
    fn symbol_servers(&self, roots: &[PathBuf], file: Option<&Path>) -> (Vec<(u64, Arc<Client>, Encoding)>, Vec<String>) {
        let st = self.lock();
        let ours = |s: &Server| match file {
            Some(path) => s.has(path),
            None => roots.iter().any(|r| s.root.starts_with(r) || r.starts_with(&s.root)),
        };
        let mut servers: Vec<_> = st.servers.iter().filter(|(_, s)| ours(s)).collect();
        servers.sort_by_key(|(id, _)| **id);
        let (mut ready, mut pending) = (Vec::new(), Vec::new());
        for (id, server) in servers {
            let name = &server.spec.name;
            match (&server.status, &server.client) {
                (Status::Ready, Some(client)) => {
                    ready.push((*id, client.clone(), server.encoding));
                    if let Some(work) = server.busy() {
                        pending.push(format!("{name} · {work}"));
                    }
                }
                (Status::Starting, _) => pending.push(format!("{name} starting…")),
                (Status::Installing, _) => pending.push(format!("{name} installing…")),
                _ => {}
            }
        }
        if file.is_some() {
            ready.truncate(1);
        }
        (ready, pending)
    }

    /// `#`: symbols across the project's servers matching `query`.
    pub async fn workspace_symbols(&self, roots: &[PathBuf], query: &str) -> Symbols {
        let (ready, pending) = self.symbol_servers(roots, None);
        let asks = ready.iter().map(|(id, client, encoding)| {
            let params = WorkspaceSymbolParams { query: query.to_string(), work_done_progress_params: Default::default(), partial_result_params: Default::default() };
            let ask = client.call::<WorkspaceSymbolRequest>(params);
            async move { (*id, *encoding, ask.await.map(flat_workspace)) }
        });
        let answers = futures::future::join_all(asks).await;
        self.symbols(ready.len(), pending, answers)
    }

    /// `@`: the symbols in `path`, in the order they appear.
    pub async fn document_symbols(&self, path: &Path) -> Symbols {
        let (ready, pending) = self.symbol_servers(&[], Some(path));
        let asks = ready.iter().map(|(id, client, encoding)| {
            let params = lsp::uri(path).map(|uri| DocumentSymbolParams { text_document: TextDocumentIdentifier { uri }, work_done_progress_params: Default::default(), partial_result_params: Default::default() });
            let ask = params.map(|p| client.call::<DocumentSymbolRequest>(p));
            async move {
                let found = match ask {
                    Some(ask) => ask.await.map(|f| flat_document(path, f)),
                    None => Ok(Vec::new()),
                };
                (*id, *encoding, found)
            }
        });
        let answers = futures::future::join_all(asks).await;
        self.symbols(ready.len(), pending, answers)
    }

    fn symbols(&self, asked: usize, pending: Vec<String>, answers: Vec<(u64, Encoding, anyhow::Result<Vec<RawSymbol>>)>) -> Symbols {
        let mut out = Symbols { asked, pending, ..Default::default() };
        let mut seen = HashSet::new();
        // Each file read once, to count its columns as the interface does.
        let mut texts: HashMap<PathBuf, Option<String>> = HashMap::new();
        let mut adopted = Vec::new();
        for (id, encoding, answer) in answers {
            match answer {
                Ok(found) => {
                    for (name, kind, container, path, range) in found {
                        if !seen.insert((path.clone(), range.start, name.clone())) {
                            continue;
                        }
                        let text = match encoding {
                            Encoding::Utf16 => None,
                            Encoding::Utf8 => texts.entry(path.clone()).or_insert_with(|| read_text(&path)).clone(),
                        };
                        adopted.push((id, path.clone()));
                        out.symbols.push(Symbol { name, kind, container, range: span(text.as_deref(), range, encoding), path });
                    }
                }
                Err(e) => out.errors.push(format!("{e:#}")),
            }
        }
        let mut st = self.lock();
        for (id, path) in adopted {
            adopt(&mut st, id, std::iter::once(path));
        }
        out
    }

    // ── Restart and stop ────────────────────────────────────────────────────

    /// Start a server afresh, with the files it had open.
    pub fn restart(&self, id: u64) {
        let env = chat_core::agent::shell_path();
        let mut st = self.lock();
        let Some(mut old) = st.servers.remove(&id) else { return };
        let files: Vec<PathBuf> = old.documents().cloned().collect();
        old.stop();
        let key = key_of(&old);
        self.log(&mut st, &key, "— restarting —");
        let new = self.start(&mut st, old.spec.clone(), old.root.clone(), files, env.as_deref());
        for owner in st.adopted.values_mut() {
            if *owner == id {
                *owner = new;
            }
        }
    }

    pub fn stop(&self, id: u64) {
        let mut st = self.lock();
        let Some(server) = st.servers.get_mut(&id) else { return };
        if matches!(server.status, Status::Starting | Status::Ready) {
            server.stop();
            let key = key_of(server);
            self.log(&mut st, &key, "— stopped —");
            self.changed(&mut st);
        }
    }

    /// Install a server Chat installed again, at its newest, and restart it.
    pub fn update(&self, id: u64) {
        let env = chat_core::agent::shell_path();
        let mut st = self.lock();
        let Some(server) = st.servers.get_mut(&id) else { return };
        server.stop();
        server.status = Status::Installing;
        let (spec, key) = (server.spec.clone(), key_of(server));
        self.log(&mut st, &key, "— updating —");
        self.install(id, spec, true, env);
        self.changed(&mut st);
    }

    pub fn restart_all(&self) {
        let ids: Vec<u64> = self.lock().servers.keys().copied().collect();
        for id in ids {
            self.restart(id);
        }
    }

    pub fn stop_all(&self) {
        let ids: Vec<u64> = self.lock().servers.keys().copied().collect();
        for id in ids {
            self.stop(id);
        }
    }

    // ── Memory ──────────────────────────────────────────────────────────────

    /// Read servers' memory every so often while any runs.
    fn sample_memory(&self, st: &mut State) {
        if st.sampling {
            return;
        }
        st.sampling = true;
        let this = self.clone();
        self.0.rt.spawn(async move {
            loop {
                let pids: Vec<(u64, u32)> = {
                    let mut st = this.lock();
                    let pids: Vec<(u64, u32)> = st.servers.iter().filter_map(|(id, s)| Some((*id, s.client.as_ref()?.pid()))).collect();
                    if pids.is_empty() {
                        st.sampling = false;
                    }
                    pids
                };
                if pids.is_empty() {
                    break;
                }
                let table = tokio::task::spawn_blocking(chat_core::reap::memory_table).await.ok().flatten();
                if let Some(table) = table {
                    let mut st = this.lock();
                    let mut moved = false;
                    for (id, pid) in &pids {
                        if let Some(server) = st.servers.get_mut(id) {
                            let memory = tree_rss(&table, *pid);
                            moved |= server.memory != memory;
                            server.memory = memory;
                        }
                    }
                    if moved {
                        this.changed(&mut st);
                    }
                }
                tokio::time::sleep(SAMPLE_EVERY).await;
            }
        });
    }
}

/// Remember `paths` as read by server `id` when it serves their language:
/// a crate's sources, `node_modules`.
fn adopt(st: &mut State, id: u64, paths: impl Iterator<Item = PathBuf>) {
    let Some(languages) = st.servers.get(&id).map(|s| s.spec.languages.clone()) else { return };
    for path in paths {
        if lsp::language_id(&path).is_some_and(|l| languages.iter().any(|x| x == l)) {
            st.adopted.entry(path).or_insert(id);
        }
    }
}

/// How a server reads in a file's header: its text, whether it's a warning,
/// and a tooltip.
pub fn badge(server: &Server) -> (String, bool, Option<String>) {
    let name = &server.spec.name;
    match &server.status {
        Status::Installing => (format!("{name} installing…"), false, Some("Installing it for you, on first use. Its output is in the ⚡ menu's logs.".to_string())),
        Status::Starting => (format!("{name} starting…"), false, None),
        Status::Ready => match server.busy() {
            Some(work) => (format!("{name} · {work}"), false, None),
            None => (name.clone(), false, Some(format!("{name} is running in {}", server.root.display()))),
        },
        Status::NotFound => (
            format!("{name} not found"),
            true,
            Some(match (&server.note, lsp::install_hint(name)) {
                (Some(note), Some(hint)) => format!("{note} Or install it yourself: {hint}"),
                (Some(note), None) => note.clone(),
                (None, Some(hint)) => format!("Install it to go to definitions here: {hint}"),
                (None, None) => format!("`{}` isn't on your PATH.", server.spec.command),
            }),
        ),
        Status::Failed(why) => (format!("{name} crashed"), true, Some(why.clone())),
        Status::Stopped => (format!("{name} stopped"), false, Some("Restart it from the ⚡ menu in the project rail.".to_string())),
    }
}

fn views(st: &State) -> Vec<ServerView> {
    let env = chat_core::agent::shell_path();
    let mut out: Vec<ServerView> = st
        .servers
        .iter()
        .map(|(id, s)| ServerView {
            id: *id,
            name: s.spec.name.clone(),
            command: s.spec.command.clone(),
            root: s.root.clone(),
            folder: folder(&s.root),
            status: s.status.clone(),
            busy: s.busy(),
            memory: s.memory,
            note: s.note.clone(),
            hint: lsp::install_hint(&s.spec.name),
            managed: s.status != Status::Installing && lsp::install::managed(&s.spec, env.as_deref()),
            log: log_key(&key_of(s)),
            documents: s.documents().cloned().collect(),
        })
        .collect();
    out.sort_by(|a, b| (&a.root, &a.name, a.id).cmp(&(&b.root, &b.name, b.id)));
    out
}

// ── Commands ────────────────────────────────────────────────────────────────

use tauri::State as S;

#[tauri::command]
pub fn lsp_servers(lsp: S<'_, Lsp>) -> Vec<ServerView> {
    lsp.servers()
}

#[tauri::command]
pub async fn lsp_open(lsp: S<'_, Lsp>, path: PathBuf, text: Option<String>) -> Result<(), ()> {
    let lsp = lsp.inner().clone();
    // Finding and starting a server reads the disk and may spawn: off the async threads.
    let _ = tokio::task::spawn_blocking(move || lsp.open(&path, text)).await;
    Ok(())
}

#[tauri::command]
pub fn lsp_change(lsp: S<'_, Lsp>, path: PathBuf, text: String) {
    lsp.change(&path, text)
}

#[tauri::command]
pub fn lsp_close(lsp: S<'_, Lsp>, path: PathBuf) {
    lsp.close(&path)
}

/// How `text` (a diff's new side) lines up with the server's copy of `path`:
/// for each line of `text`, the server's line it is unchanged as, and back.
#[derive(Serialize)]
pub struct LineMap {
    to_server: Vec<Option<usize>>,
    from_server: Vec<Option<usize>>,
}

#[tauri::command]
pub fn lsp_line_map(lsp: S<'_, Lsp>, path: PathBuf, text: String) -> Option<LineMap> {
    let st = lsp.lock();
    let doc = st.servers.values().find(|s| s.has(&path))?.text(&path)?;
    Some(LineMap { to_server: position::line_map(&text, doc), from_server: position::line_map(doc, &text) })
}

#[tauri::command]
pub fn lsp_navigable(lsp: S<'_, Lsp>, path: PathBuf) -> bool {
    lsp.navigable(&path)
}

#[tauri::command]
pub async fn lsp_definition(lsp: S<'_, Lsp>, path: PathBuf, at: At, word: Option<String>) -> Result<Vec<Place>, String> {
    lsp.inner().clone().definition(&path, at, word).await
}

#[tauri::command]
pub async fn lsp_references(lsp: S<'_, Lsp>, path: PathBuf, at: At) -> Result<Vec<Place>, String> {
    lsp.inner().clone().references(&path, at).await
}

#[tauri::command]
pub async fn lsp_hover(lsp: S<'_, Lsp>, path: PathBuf, at: At) -> Result<Option<String>, ()> {
    Ok(lsp.inner().clone().hover(&path, at).await)
}

#[tauri::command]
pub async fn lsp_highlights(lsp: S<'_, Lsp>, path: PathBuf, at: At) -> Result<Option<Vec<Highlight>>, ()> {
    Ok(lsp.inner().clone().highlights(&path, at).await)
}

#[tauri::command]
pub async fn lsp_workspace_symbols(lsp: S<'_, Lsp>, roots: Vec<PathBuf>, query: String) -> Result<Symbols, ()> {
    Ok(lsp.inner().clone().workspace_symbols(&roots, &query).await)
}

#[tauri::command]
pub async fn lsp_document_symbols(lsp: S<'_, Lsp>, path: PathBuf) -> Result<Symbols, ()> {
    Ok(lsp.inner().clone().document_symbols(&path).await)
}

#[derive(Serialize)]
pub struct Log {
    pub key: String,
    pub lines: Vec<String>,
}

#[tauri::command]
pub fn lsp_log(lsp: S<'_, Lsp>, name: String, root: PathBuf) -> Log {
    let (key, lines) = lsp.log_of(&name, &root);
    Log { key, lines }
}

#[tauri::command]
pub async fn lsp_restart(lsp: S<'_, Lsp>, id: u64) -> Result<(), ()> {
    let lsp = lsp.inner().clone();
    let _ = tokio::task::spawn_blocking(move || lsp.restart(id)).await;
    Ok(())
}

#[tauri::command]
pub fn lsp_stop(lsp: S<'_, Lsp>, id: u64) {
    lsp.stop(id)
}

#[tauri::command]
pub async fn lsp_update(lsp: S<'_, Lsp>, id: u64) -> Result<(), ()> {
    let lsp = lsp.inner().clone();
    let _ = tokio::task::spawn_blocking(move || lsp.update(id)).await;
    Ok(())
}

#[tauri::command]
pub async fn lsp_restart_all(lsp: S<'_, Lsp>) -> Result<(), ()> {
    let lsp = lsp.inner().clone();
    let _ = tokio::task::spawn_blocking(move || lsp.restart_all()).await;
    Ok(())
}

#[tauri::command]
pub fn lsp_stop_all(lsp: S<'_, Lsp>) {
    lsp.stop_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn positions_convert_between_utf16_and_the_servers_count() {
        let text = "fn a() {}\r\nlet é = \"😀\"; x\n";
        // `x` on line 1: 13 characters, 14 UTF-16 units, 17 bytes in.
        let line = position::line(text, 1).unwrap();
        let byte = line.find(" x").unwrap() + 1;
        let at = At { line: 1, character: 14 };
        assert_eq!(to_server(text, at, Encoding::Utf16), Some(Position::new(1, 14)));
        assert_eq!(to_server(text, at, Encoding::Utf8), Some(Position::new(1, byte as u32)));
        assert_eq!(from_server(text, Position::new(1, byte as u32), Encoding::Utf8), at);
        assert_eq!(from_server(text, Position::new(1, 14), Encoding::Utf16), at);
        // Past the line's end, its end; past the text, nothing to ask about.
        assert_eq!(from_server(text, Position::new(0, 99), Encoding::Utf8), At { line: 0, character: 9 });
        assert_eq!(to_server(text, At { line: 9, character: 0 }, Encoding::Utf16), None);
    }

    #[test]
    fn hovers_read_as_markdown() {
        let plain = HoverContents::Markup(lsp_types::MarkupContent { kind: MarkupKind::PlainText, value: "fn a()".into() });
        assert_eq!(hover_markdown(plain).as_deref(), Some("```\nfn a()\n```"));
        let parts = HoverContents::Array(vec![
            MarkedString::LanguageString(lsp_types::LanguageString { language: "rust".into(), value: "fn a()".into() }),
            MarkedString::String("Docs.".into()),
        ]);
        assert_eq!(hover_markdown(parts).as_deref(), Some("```rust\nfn a()\n```\n\nDocs."));
        assert_eq!(hover_markdown(HoverContents::Scalar(MarkedString::String("  ".into()))), None);
    }

    #[test]
    fn sums_memory_down_the_process_tree() {
        let table = "  1     0   100\n 50     1  2048\n 51    50  1024\n 52    51   512\n 60     1  4096\n";
        assert_eq!(tree_rss(table, 50), Some((2048 + 1024 + 512) * 1024));
        assert_eq!(tree_rss(table, 60), Some(4096 * 1024));
        assert_eq!(tree_rss(table, 99), None);
    }

    struct Collect(Mutex<Vec<(String, serde_json::Value)>>);
    impl Emit for Collect {
        fn emit(&self, event: &str, payload: serde_json::Value) {
            self.0.lock().unwrap().push((event.to_string(), payload));
        }
        fn emit_to(&self, _: &str, event: &str, payload: serde_json::Value) {
            self.emit(event, payload);
        }
    }

    /// Wait for `ok`, asking every 100ms, up to `secs`.
    fn wait(secs: u64, mut ok: impl FnMut() -> bool) -> bool {
        let deadline = std::time::Instant::now() + Duration::from_secs(secs);
        while std::time::Instant::now() < deadline {
            if ok() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    }

    fn ready(lsp: &Lsp, secs: u64) -> bool {
        wait(secs, || lsp.servers().iter().any(|s| s.status == Status::Ready && s.busy.is_none()))
    }

    /// A real round trip through the manager: a file opens, its server
    /// starts, and it answers for definitions, references, highlights, hover
    /// and symbols in UTF-16. rust-analyzer when it's on PATH; else the
    /// TypeScript server, installed as a user would get it. Skipped when
    /// neither can be had (offline, say).
    #[test]
    fn drives_a_real_server() {
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let base = std::env::temp_dir().join(format!("chat-lsp-manager-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let base = dunce::canonicalize(&base).unwrap();
        let env = chat_core::agent::shell_path();
        let rust = chat_core::lsp::which("rust-analyzer", env.as_deref()).filter(|p| !chat_core::lsp::proxy_missing(p)).is_some()
            && chat_core::lsp::which("cargo", env.as_deref()).is_some();
        let (file, text, call, def) = if rust {
            std::fs::create_dir_all(base.join("src")).unwrap();
            std::fs::write(base.join("Cargo.toml"), "[package]\nname = \"demo\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
            // `é` before the call makes UTF-8 and UTF-16 columns differ.
            let text = "/// Doubles.\nfn twice(x: i32) -> i32 { x * 2 }\nfn main() { let é = 1; let _ = twice(é); }\n";
            (base.join("src/main.rs"), text, At { line: 2, character: 31 }, At { line: 1, character: 3 })
        } else {
            if chat_core::lsp::which("npm", env.as_deref()).is_none() {
                eprintln!("skipped: no rust-analyzer and no npm");
                return;
            }
            std::fs::write(base.join("package.json"), "{}").unwrap();
            let text = "/** Doubles. */\nfunction twice(x: number) { return x * 2; }\nconst é = 1; twice(é);\n";
            (base.join("main.ts"), text, At { line: 2, character: 13 }, At { line: 1, character: 9 })
        };
        std::fs::write(&file, text).unwrap();
        // Installs go to a scratch folder, not the user's.
        if !rust {
            // SAFETY: set before any thread of this test reads it; other tests don't read it.
            unsafe { std::env::set_var("CHAT_CONFIG_DIR", base.join("config")) };
        }
        let emit = Arc::new(Collect(Mutex::default()));
        let roots = vec![base.clone()];
        let lsp = Lsp::new(emit.clone(), rt.handle().clone(), Arc::new(move || (Vec::new(), roots.clone())));
        lsp.open(&file, None);
        let views = lsp.servers();
        assert_eq!(views.len(), 1, "{views:?}");
        assert_eq!(views[0].documents, vec![file.clone()]);
        if !ready(&lsp, 180) {
            let views = lsp.servers();
            let (_, log) = lsp.log_of(&views[0].name, &views[0].root);
            // No network to install with: nothing to test here.
            if !rust && matches!(views[0].status, Status::Failed(_) | Status::Installing) {
                eprintln!("skipped: couldn't install the TypeScript server\n{}", log.join("\n"));
                return;
            }
            panic!("{views:?}\n{}", log.join("\n"));
        }
        let defs = (0..40).find_map(|_| {
            let found = rt.block_on(lsp.definition(&file, call, None)).ok().filter(|d| !d.is_empty());
            if found.is_none() {
                std::thread::sleep(Duration::from_millis(250));
            }
            found
        });
        let defs = defs.expect("a definition");
        assert_eq!(dunce::canonicalize(&defs[0].path).unwrap(), file);
        assert_eq!(defs[0].range.start, def);
        assert!(defs[0].text.contains("twice"), "{:?}", defs[0]);

        let refs = rt.block_on(lsp.references(&file, call)).unwrap();
        assert!(refs.len() >= 2, "{refs:?}");
        assert!(refs.iter().any(|r| r.range.start == call), "{refs:?}");

        let lit = rt.block_on(lsp.highlights(&file, call)).unwrap_or_default();
        assert!(lit.iter().any(|h| h.from == call), "{lit:?}");

        let hover = rt.block_on(lsp.hover(&file, call)).expect("hover");
        assert!(hover.contains("twice"), "{hover}");

        let symbols = rt.block_on(lsp.document_symbols(&file));
        assert!(symbols.symbols.iter().any(|s| s.name == "twice" && s.range.start.line == 1), "{symbols:?}");

        // Edits go to the server: a new function is found at once.
        let edited = if rust { format!("{text}fn thrice() {{}}\n") } else { format!("{text}function thrice() {{}}\n") };
        lsp.change(&file, edited);
        assert!(wait(20, || rt.block_on(lsp.document_symbols(&file)).symbols.iter().any(|s| s.name == "thrice")));

        // Logged, and pushed.
        let views = lsp.servers();
        let (_, log) = lsp.log_of(&views[0].name, &views[0].root);
        assert!(log.iter().any(|l| l.contains("textDocument/definition")), "{log:?}");
        std::thread::sleep(FRAME * 3);
        assert!(emit.0.lock().unwrap().iter().any(|(e, _)| e == SERVERS_EVENT));

        // Stopping keeps it stopped; restarting brings it back with its files.
        let id = views[0].id;
        lsp.stop(id);
        assert!(matches!(lsp.servers()[0].status, Status::Stopped));
        lsp.restart(id);
        assert!(ready(&lsp, 120));
        assert_eq!(lsp.servers()[0].documents, vec![file.clone()]);

        lsp.close(&file);
        assert!(lsp.servers()[0].documents.is_empty());
        lsp.shutdown();
        drop(rt);
        let _ = std::fs::remove_dir_all(&base);
    }
}
