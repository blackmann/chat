//! Terminal shells in pseudo-terminals, one per tab (the workspace opens one per
//! project folder). A shell outlives its view: switching projects or reloading
//! the window only detaches the output, and opening the same id again gets the
//! tail of what it printed, so the tab comes back as it was.
//!
//! Wiring, in lib.rs:
//!   mod terminal;
//!   .setup(|app| { terminal::manage(app); … })
//!   .invoke_handler(tauri::generate_handler![terminal::terminal_open, terminal::terminal_write, terminal::terminal_resize, terminal::terminal_ack, terminal::terminal_kill, terminal::terminal_busy])
//!   RunEvent::Exit => { terminal::kill_all(app); … }   // before chat_core::reap::all()
//!
//! Shells aren't spared from `chat_core::reap`: as in the GPUI app they're the
//! app's children and `reap::all` takes down whatever they left running.

use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Condvar, Mutex, mpsc},
    thread,
    time::Duration,
};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use tauri::{
    Manager, State,
    ipc::{Channel, InvokeBody, InvokeResponseBody, Request, Response},
};

/// What's kept of a shell's output for a view that opens it again.
const SCROLLBACK: usize = 1024 * 1024;
/// Output the view may fall behind by before the shell has to wait.
const MAX_PENDING: usize = 1024 * 1024;
/// A view that stops acknowledging (its window reloaded) mustn't freeze the shell.
const ACK_WAIT: Duration = Duration::from_secs(1);
/// How long to keep reading after the shell ends while something it started in
/// the background still holds the terminal open.
const DRAIN: Duration = Duration::from_millis(300);

/// Output arrives as bytes, and the end as `{"exit": code}`.
pub type Output = Channel<InvokeResponseBody>;

/// The tail of the output, at most [`SCROLLBACK`] bytes.
#[derive(Default)]
struct Ring {
    bytes: VecDeque<u8>,
    /// Bytes have fallen off the front, so it may start mid-line.
    cut: bool,
}

impl Ring {
    fn push(&mut self, bytes: &[u8]) {
        self.bytes.extend(bytes);
        if self.bytes.len() > SCROLLBACK {
            self.bytes.drain(..self.bytes.len() - SCROLLBACK);
            self.cut = true;
        }
    }

    /// From the first whole line when it was cut, so a replay doesn't start
    /// inside an escape sequence or a character.
    fn replay(&self) -> Vec<u8> {
        let (a, b) = self.bytes.as_slices();
        let all = [a, b].concat();
        if !self.cut {
            return all;
        }
        all.iter().position(|&b| b == b'\n').map_or(Vec::new(), |at| all[at + 1..].to_vec())
    }
}

#[derive(Default)]
struct Inner {
    ring: Ring,
    /// The view showing it, if one is.
    output: Option<Output>,
    /// Sent to the view and not yet acknowledged as drawn.
    pending: usize,
    exit: Option<i32>,
}

/// What the reader and the waiter share with the commands.
#[derive(Default)]
struct Shared {
    inner: Mutex<Inner>,
    /// Signalled when `pending` drops or the view changes.
    drawn: Condvar,
}

impl Shared {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Keeps the bytes and shows them, holding the shell back while the view is
    /// more than [`MAX_PENDING`] behind.
    fn output(&self, bytes: &[u8]) {
        let mut inner = self.lock();
        inner.ring.push(bytes);
        let Some(output) = inner.output.clone() else { return };
        if output.send(InvokeResponseBody::Raw(bytes.to_vec())).is_err() {
            inner.output = None;
            return;
        }
        inner.pending = inner.pending.saturating_add(bytes.len());
        while inner.pending > MAX_PENDING && inner.output.is_some() {
            let (next, wait) = self.drawn.wait_timeout(inner, ACK_WAIT).unwrap_or_else(|e| e.into_inner());
            inner = next;
            if wait.timed_out() {
                inner.pending = 0;
            }
        }
    }

    fn exited(&self, code: i32) {
        let mut inner = self.lock();
        inner.exit = Some(code);
        if let Some(output) = &inner.output {
            let _ = output.send(exit_message(code));
        }
    }
}

fn exit_message(code: i32) -> InvokeResponseBody {
    InvokeResponseBody::Json(format!("{{\"exit\":{code}}}"))
}

pub struct Session {
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
    shared: Arc<Shared>,
}

impl Session {
    fn write(&self, bytes: &[u8]) -> Result<(), String> {
        let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        writer.write_all(bytes).and_then(|()| writer.flush()).map_err(|e| e.to_string())
    }

    fn resize(&self, size: PtySize) {
        let _ = self.master.lock().unwrap_or_else(|e| e.into_inner()).resize(size);
    }

    /// Whether the shell is running something, rather than waiting at its prompt.
    fn is_busy(&self) -> bool {
        #[cfg(unix)]
        {
            let leader = self.master.lock().unwrap_or_else(|e| e.into_inner()).process_group_leader();
            leader.is_some_and(|leader| Some(leader as u32) != self.pid)
        }
        #[cfg(not(unix))]
        false
    }

    /// Ends the shell and whatever runs in the foreground of its terminal.
    fn kill(&self) {
        {
            // Lets the reader go on, if it's waiting for the view.
            let mut inner = self.shared.lock();
            inner.output = None;
            inner.pending = 0;
            self.shared.drawn.notify_all();
        }
        #[cfg(unix)]
        if let Some(pid) = self.pid {
            let foreground = self.master.lock().unwrap_or_else(|e| e.into_inner()).process_group_leader();
            // The shell leads its own session, so its id is its group's too.
            for group in [foreground, Some(pid as i32)].into_iter().flatten() {
                unsafe { libc::killpg(group, libc::SIGHUP) };
            }
        }
        // Windows: closing the console (when the session drops) ends what's attached to it.
        let _ = self.killer.lock().unwrap_or_else(|e| e.into_inner()).kill();
    }
}

/// The shell a new terminal runs: the login shell on Unix, and on Windows
/// PowerShell 7 when it's installed, else the PowerShell that ships with it.
fn shell(path: Option<&str>) -> CommandBuilder {
    #[cfg(windows)]
    {
        let path = path.map(std::ffi::OsString::from).or_else(|| std::env::var_os("PATH"));
        let found = |name: &str| path.as_ref().is_some_and(|path| std::env::split_paths(path).any(|d| d.join(name).is_file()));
        let mut shell = CommandBuilder::new(if found("pwsh.exe") { "pwsh.exe" } else { "powershell.exe" });
        shell.arg("-NoLogo");
        shell
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        let mut shell = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()));
        shell.arg("-l");
        shell
    }
}

fn spawn(mut command: CommandBuilder, size: PtySize) -> Result<Session, String> {
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    // Apps opened from the Dock or Finder have no language set, which breaks accents.
    if std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        command.env("LANG", "en_US.UTF-8");
    }
    let explain = |error: anyhow::Error| format!("Couldn't start the shell: {error}");
    let pair = native_pty_system().openpty(size).map_err(explain)?;
    let mut child = pair.slave.spawn_command(command).map_err(explain)?;
    // Reading only ends once every copy of this side is closed.
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(explain)?;
    let writer = pair.master.take_writer().map_err(explain)?;
    let killer = child.clone_killer();
    let pid = child.process_id();
    let shared = Arc::new(Shared::default());

    let (finished, drained) = mpsc::channel::<()>();
    thread::Builder::new().name("terminal-read".into()).spawn({
        let shared = shared.clone();
        move || {
            let mut buffer = vec![0; 64 * 1024];
            while let Ok(count) = reader.read(&mut buffer)
                && count > 0
            {
                shared.output(&buffer[..count]);
            }
            drop(finished);
        }
    }).map_err(|e| e.to_string())?;
    thread::Builder::new().name("terminal-wait".into()).spawn({
        let shared = shared.clone();
        move || {
            let code = child.wait().map_or(1, |status| status.exit_code() as i32);
            let _ = drained.recv_timeout(DRAIN);
            shared.exited(code);
        }
    }).map_err(|e| e.to_string())?;

    Ok(Session {
        master: Mutex::new(pair.master),
        writer: Mutex::new(writer),
        killer: Mutex::new(killer),
        pid,
        shared,
    })
}

/// Every shell, by the id its view knows it as.
#[derive(Default, Clone)]
pub struct Terminals(Arc<Mutex<HashMap<String, Arc<Session>>>>);

impl Terminals {
    fn get(&self, id: &str) -> Option<Arc<Session>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned()
    }

    fn remove(&self, id: &str) -> Option<Arc<Session>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(id)
    }

    fn kill_all(&self) {
        let all: Vec<_> = self.0.lock().unwrap_or_else(|e| e.into_inner()).drain().map(|(_, s)| s).collect();
        for session in all {
            session.kill();
        }
    }
}

pub fn manage(app: &tauri::App) {
    app.manage(Terminals::default());
}

/// Ends every shell, as the app quits.
pub fn kill_all(app: &tauri::AppHandle) {
    if let Some(terminals) = app.try_state::<Terminals>() {
        terminals.kill_all();
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Shows the shell `id` in a view, starting it in `cwd` if it isn't running.
/// Returns the output kept from before, for a view opening it again; what
/// follows comes through `output`.
#[tauri::command(async)]
pub fn terminal_open(terminals: State<Terminals>, id: String, cwd: PathBuf, cols: u16, rows: u16, output: Output) -> Result<Response, String> {
    let session = match terminals.get(&id) {
        Some(session) => {
            session.resize(size(cols, rows));
            session
        }
        None => {
            if !cwd.is_dir() {
                return Err(format!("{} isn't a folder", cwd.display()));
            }
            // Blocks on the first call while the login shell reports it; the app warms it at startup.
            let path = chat_core::agent::shell_path();
            let mut command = shell(path.as_deref());
            command.cwd(&cwd);
            if let Some(path) = &path {
                command.env("PATH", path);
            }
            let session = Arc::new(spawn(command, size(cols, rows))?);
            let mut all = terminals.0.lock().unwrap_or_else(|e| e.into_inner());
            // Another view opened it meanwhile: keep theirs.
            if let Some(other) = all.get(&id) {
                let other = other.clone();
                drop(all);
                session.kill();
                other
            } else {
                all.insert(id, session.clone());
                session
            }
        }
    };
    // Under the lock, so nothing printed in between is lost or shown twice.
    let mut inner = session.shared.lock();
    let replay = inner.ring.replay();
    if let Some(code) = inner.exit {
        let _ = output.send(exit_message(code));
    }
    inner.output = Some(output);
    inner.pending = 0;
    session.shared.drawn.notify_all();
    Ok(Response::new(replay))
}

/// Types into the shell. The body is the raw bytes; the id comes in the
/// `terminal-id` header, so pastes don't go through JSON.
#[tauri::command(async)]
pub fn terminal_write(terminals: State<Terminals>, request: Request) -> Result<(), String> {
    let id = request.headers().get("terminal-id").and_then(|v| v.to_str().ok()).ok_or("No terminal-id header")?;
    let InvokeBody::Raw(bytes) = request.body() else { return Err("Expected raw bytes".into()) };
    terminals.get(id).map_or(Ok(()), |session| session.write(bytes))
}

#[tauri::command(async)]
pub fn terminal_resize(terminals: State<Terminals>, id: String, cols: u16, rows: u16) {
    if let Some(session) = terminals.get(&id) {
        session.resize(size(cols, rows));
    }
}

/// Reports that this much output has been drawn.
#[tauri::command(async)]
pub fn terminal_ack(terminals: State<Terminals>, id: String, amount: usize) {
    if let Some(session) = terminals.get(&id) {
        let mut inner = session.shared.lock();
        inner.pending = inner.pending.saturating_sub(amount);
        session.shared.drawn.notify_all();
    }
}

/// Whether closing would interrupt a command.
#[tauri::command(async)]
pub fn terminal_busy(terminals: State<Terminals>, id: String) -> bool {
    terminals.get(&id).is_some_and(|session| session.is_busy())
}

/// Ends the shell, as its tab closes.
#[tauri::command(async)]
pub fn terminal_kill(terminals: State<Terminals>, id: String) {
    if let Some(session) = terminals.remove(&id) {
        session.kill();
        // Closing the console on Windows can wait on its output being read.
        thread::spawn(move || drop(session));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    const SIZE: PtySize = PtySize { cols: 90, rows: 30, pixel_width: 0, pixel_height: 0 };

    /// Everything printed, until the exit.
    fn finish(session: &Session) -> (String, i32) {
        let started = Instant::now();
        loop {
            let inner = session.shared.lock();
            if let Some(code) = inner.exit {
                return (String::from_utf8_lossy(&inner.ring.replay()).into_owned(), code);
            }
            drop(inner);
            assert!(started.elapsed() < Duration::from_secs(30), "the shell should end");
            thread::sleep(Duration::from_millis(20));
        }
    }

    #[cfg(unix)]
    fn run(script: &str) -> Session {
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", script]);
        spawn(command, SIZE).unwrap()
    }

    #[cfg(windows)]
    fn run(script: &str) -> Session {
        let mut command = CommandBuilder::new("cmd.exe");
        command.args(["/d", "/v:on", "/c", script]);
        spawn(command, SIZE).unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn passes_text_both_ways_and_keeps_it_with_the_exit() {
        let session = run("stty size; echo $TERM; read name; echo \"hi $name\"; exit 3");
        session.write(b"Ama\r").unwrap();
        let (text, code) = finish(&session);
        assert!(text.contains("30 90"), "{text}");
        assert!(text.contains("xterm-256color"), "{text}");
        assert!(text.contains("hi Ama"), "{text}");
        assert_eq!(code, 3);
    }

    #[cfg(windows)]
    #[test]
    fn passes_text_both_ways_and_keeps_it_with_the_exit() {
        let session = run("set /p name=& echo hi !name!& exit 3");
        session.write(b"Ama\r").unwrap();
        let (text, code) = finish(&session);
        assert!(text.contains("hi Ama"), "{text:?}");
        assert_eq!(code, 3);
    }

    #[cfg(unix)]
    #[test]
    fn a_flood_without_a_view_runs_on_and_keeps_only_the_tail() {
        let session = run("i=0; while [ $i -lt 60000 ]; do echo \"line $i of the flood\"; i=$((i+1)); done");
        let (text, code) = finish(&session);
        assert_eq!(code, 0);
        assert!(text.len() <= SCROLLBACK, "{}", text.len());
        assert!(text.starts_with("line "), "{:?}", &text[..40]);
        assert!(text.trim_end().ends_with("line 59999 of the flood"));
    }

    #[cfg(unix)]
    #[test]
    fn kill_ends_a_running_shell() {
        let session = run("sleep 30");
        let started = Instant::now();
        session.kill();
        finish(&session);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_cut_ring_replays_from_a_whole_line() {
        let mut ring = Ring::default();
        ring.push(b"one\ntwo\n");
        assert_eq!(ring.replay(), b"one\ntwo\n");
        ring.push(&vec![b'x'; SCROLLBACK - 4]);
        assert!(ring.cut);
        assert_eq!(ring.replay(), vec![b'x'; SCROLLBACK - 4]);
    }
}
