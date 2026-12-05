# Threads that hand off work and talk to each other

Status: draft for approval · 2026-12-05

## Why

Today every thread in Chat stands alone. When an agent hits a job that should
run on its own (a review, a side investigation, a second piece of a big task),
the only way to split it is for the person to open a thread, retype the
context, watch it, and carry the answer back by hand.

T3 Code lets an agent do that itself: start a thread with a task, carry on,
and be woken with the answer when the thread finishes; or message a thread
that already exists and get its reply. The user wants the same in Chat,
"like T3 Code", and chose that a handed-off thread is **an ordinary thread in
the sidebar** they can open and type into, not a card folded inside the parent.

Success: from inside a thread, an agent starts a second thread with a task,
the person can watch or steer that thread like any other, and when it
finishes the first thread's agent receives the result without the person
copying anything.

## Goals

1. An agent can start a new thread in the same project with a task.
2. The started thread is a normal sidebar thread, marked with the thread that
   started it. The person can open it, read it, type into it, stop it.
3. When that thread's turn ends, its result is delivered to the parent thread
   as a new message, and the parent's agent picks it up.
4. An agent can list the project's threads, read one's latest reply, and send
   a message to an existing thread; that thread's reply comes back the same way.
5. Links and pending results survive quitting and reopening Chat.

## Non-goals (for this version)

- Choosing a model or effort per handed-off task, or handing off to a
  different agent (say Claude to Codex). The child copies the parent's agent
  and choices exactly. Agents name their modes in their own terms, so a mode
  on one agent can't be checked against a mode on another; until it can,
  handing to another agent would break the "never more permissive" rule.
- Running a child in its own git worktree.
- Cancelling or checking on a child from the parent's agent (`task_cancel`,
  `task_status`). The person can stop a child from its own thread.
- Threads in other projects or on other machines.
- Showing a child's transcript inside the parent.

## Anti-goals (would be a failure even if it works)

- **Runaway agents.** An agent spawning threads in a loop, or two threads
  waking each other forever. Hard limits below.
- **A child doing more than the parent may.** A child never gets a more
  permissive mode than its parent had.
- **Surprise interruptions.** A result must never cut into a parent's running
  turn; it waits until the turn ends.
- **The app freezing** while a child works. Nothing blocks the UI thread or
  holds a tool call open for minutes.

## How Chat works today (what this builds on)

- Every agent session gets Chat's own stdio MCP server, `chat`
  (`crates/core/src/worktree_tool.rs`), started as `chat --worktree-tool …`
  with the calling thread's id. Calls go to the running app over a Unix
  socket; the app handles them in `Workspace::listen_for_worktrees`
  (`src/workspace.rs`). Tools today: `set_worktree`, `set_title`,
  `browser_*`, `canvas_*`. Browser calls already wait for an answer from the
  app, so request/answer over the socket exists.
- A prompt reaches a thread through `Thread::submit(shown, text, steer)`;
  `Workspace::connect` starts a session if the thread has none (sessions are
  stopped when idle beyond `LIVE_SESSIONS = 4` and resumed on demand).
- `submit` already queues a message (in `Thread.queued`) while the thread is
  `Running` or `Waiting`, and steers only when asked. That queue is in memory
  only and doesn't record who sent each message.
- A turn ends with `Block::TurnEnded` and an `agent::Stop` (finished,
  refused, out of tokens, cancelled) or a failure. `ThreadState` has `Idle`
  (never started, or stopped), `Running`, `Waiting` (needs the person),
  `Done` (a turn ended, including refused and out of tokens) and `Failed`.
  `Thread` doesn't keep the `Stop` after applying it.
- Threads carry two ids: `Thread.id`, an in-memory number given out afresh on
  every load (`store.rs` `load`), and `Thread.stored`, the database row id,
  set once the thread is first saved. The `chat` server is started with
  `Thread.id`.
- Threads are saved in SQLite (`crates/core/src/store.rs`), schema changes
  through `store/migrations.rs`.

## Approaches considered

1. **Wake the parent with a message (chosen).** The hand-off tool returns at
   once with the new thread's id. When the child's turn ends, the app submits
   the result into the parent thread as a message from Chat. Nothing is held
   open, it survives restarts (the pending result is saved), and it works the
   same for every agent Chat supports. This is how T3 Code does it.
2. **Hold the tool call open until the child finishes.** Simplest for the
   agent, but a call that lasts minutes hits agents' tool timeouts, keeps the
   parent's turn "running" the whole time, and is lost if Chat quits.
3. **Folded subagent cards in the parent.** Rejected by the user: harder to
   step into and steer.

## Design

### Tools added to the `chat` MCP server

All act for the calling thread and only see threads in that thread's
project.

**Ids agents see are the saved row ids (`Thread.stored`)**, because an
agent's session outlives a restart and the in-memory ids are renumbered on
every load. `start_thread` saves the new thread at once so it has a row id to
return. The server keeps being started with the in-memory id; the app maps
between the two when it handles a call.

| Tool | Arguments | Returns |
|---|---|---|
| `start_thread` | `task` (required), `title` (optional) | the new thread's id and title, at once |
| `list_threads` | none | id, title, state (running / needs the person / finished / not started or stopped / failed, from `Running` / `Waiting` / `Done` / `Idle` / `Failed`), whether it was started by the caller |
| `read_thread` | `thread` | its title, state, and the text of its latest finished reply (cut to a limit) |
| `send_to_thread` | `thread`, `message` | at once: "sent" or why not |

Tool descriptions tell the agent the reply arrives later as a message, so it
should carry on or end its turn rather than wait or poll.

### Starting a thread

- The new thread goes in the caller's project, right below the caller in the
  sidebar, with the given title (or one taken from the task).
- It uses the caller's agent and copies the caller's current choices (model,
  effort, mode) exactly. If the person later changes the child's mode, that's
  their call, as in any thread.
- It uses the caller's working folder and the worktrees the caller reported,
  so it sees the same files.
- The task is submitted as its first message, shown in its transcript as
  coming from the parent ("From *‹parent title›*: …").
- It is saved with `parent = caller`. The first message carries the caller
  as its sender (see "Who gets the reply").

### Sending to an existing thread

- The message is submitted to the target as a follow-up, queued (never
  steering) if the target is mid-turn, shown as from the sender.
- The message carries the sender, so the turn it starts reports back to the
  sender (see "Who gets the reply").
- The target runs in whatever mode it has. It's an existing thread the person
  set up, so its mode is already the person's choice.

### Who gets the reply

**Each message carries its sender**: the person, or a thread. Queued
messages keep their sender, and the queue is saved so it survives a restart.
A turn reports back to the thread that sent the message which started it.
When several queued messages are sent together as one turn, it reports to
every thread among their senders. When such a turn ends:

- **Finished** (`Stop::Finished`): the sender receives a message from Chat:
  `Thread #‹id› "‹title›" finished: ‹latest reply text, cut to a limit›`,
  plus how to read more (`read_thread`).
- **Refused, out of tokens, stopped or failed:** the sender receives a short
  message saying so, with the reason. The thread notes the turn's `Stop` (or
  failure) when the turn ends, so this can be told apart from a finish.
- **Needs the person** (`Waiting` on a permission or question): nothing is
  sent; the turn hasn't ended. The child shows as needing attention in the
  sidebar like any thread, and the person answers it there.

A turn started by the person typing into the child does **not** wake the
parent. Only a turn started by `start_thread` or `send_to_thread` reports back.

### Delivering into the parent

- If the parent is idle, the message is submitted at once (connecting its
  session if it was stopped).
- If the parent is mid-turn or waiting on the person, the message is held and
  submitted when that turn ends, queued, never steering.
- Held messages are saved, so a result that arrived just before quitting is
  delivered after reopening.
- The message shows in the parent's transcript as from Chat, with the child's
  title, clickable to open the child.

### Limits

- A thread can have at most **4** unfinished children at once (`Running` or
  `Waiting`); `start_thread` beyond that returns an error saying so.
- Depth: a thread started by `start_thread` can start its own threads, at most
  **2** levels below a thread the person started.
- Ping-pong: a thread can be woken by other threads at most **10** times in a
  row without the person sending anything **in that thread**; after that,
  results are held and the thread shows a note that it's waiting for the
  person. The person sending a message there resets its count.
- `send_to_thread` to itself, to a thread in another project, or to an unknown
  id returns an error.

### Stopping and removing

- Stopping a parent's turn doesn't stop its children (they're the person's
  threads too); it just means their results are held until the parent next
  ends a turn.
- Deleting a parent keeps its children; their `parent` link is cleared, and
  results owed to it are dropped.
- Deleting a child drops its link; the parent gets nothing.

### Sidebar and transcript

- A child shows a small "from *‹parent title›*" line under its title. Clicking
  it opens the parent.
- The parent's tool-call row for `start_thread` names the child and opens it
  on click.

### Saved state

A migration adds to `threads`: `parent INTEGER NULL` (a row id) and
`wakes INTEGER NOT NULL DEFAULT 0` (the ping-pong counter). It also saves
what's in flight: queued messages with their senders, which threads a running
turn owes a reply to, and results held for a busy parent. A turn cut off by
quitting reports as stopped when Chat reopens.

## Testing

- Unit tests in `worktree_tool.rs` for the new tools' schemas and argument
  checks.
- End-to-end tests in `src/workspace/e2e.rs` with the Mock agent only:
  starting a thread from a tool call puts a linked thread in the sidebar and
  runs its task; its finished turn lands in the parent as a message; a result
  arriving mid-turn waits for the turn to end; the limits refuse a fifth
  child and stop ping-pong; links and held results survive a save and reload.
- Never touch the real `~/Library/Application Support/Chat`; tests use
  `CHAT_CONFIG_DIR`.

## Calls made in writing this up (check these)

- Ids agents see are saved row ids, so they stay the same across restarts.
- Handing work to a different agent is left out of this version, because
  modes can't be compared across agents.
- Each message carries its sender; a turn reports to whoever started it.
- `send_to_thread` runs the target in its existing mode.
- Unfinished children (running or waiting on the person) count toward the
  limit of 4.

## Left to the builder

- Exact wording of tool descriptions and of the delivered messages.
- The cut-off length for delivered replies.
- Whether held results live in a new table or a column.
- How the "from parent" line looks, within the sidebar's existing style.
