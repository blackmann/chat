# Threads that send work and talk to each other (a port of T3 Code's)

Status: draft for approval · 2026-12-05

## Why

Every thread in Chat stands alone. To split work, the person opens a thread,
retypes the context, watches it, and carries the answer back by hand.

T3 Code lets an agent do that itself, and the user wants Chat to work the way
T3 Code does: an agent can send work to a new thread, send a message to a
thread that already exists, and hand a task to a child agent that wakes it
when it's done. This design ports T3 Code's implementation (read from its
source, `pingdotgg/t3code`, Dec 2026) onto Chat's own pieces. Where Chat
can't match T3 exactly, the difference is called out.

Success: from inside a thread, an agent can (1) start a new sidebar thread
with a task, (2) message any thread and wait for its reply, and (3) hand a
task to a child that runs on its own and wakes the parent with the result,
all without the person copying anything, and never with more permission
than the thread that asked.

## Goals

1. **New threads:** an agent starts one or several new top-level threads in
   its project, each with a first message (T3: `t3_thread_launch`,
   `create_threads`).
2. **Existing threads:** an agent lists, searches and reads threads, sends
   one a message, waits briefly for its reply, and stops its turn (T3:
   `t3_thread_list`, `t3_thread_search`, `t3_thread_read`, `t3_thread_send`,
   `t3_thread_wait`, `t3_thread_interrupt`).
3. **Hand-offs:** an agent hands a task to a child agent that runs on its
   own; the child's result wakes the parent. The parent can check on or
   cancel it (T3: `delegate_task`, `task_status`, `task_cancel`).
4. Messages from another thread are labelled with the sending thread and
   link back to it.
5. A thread an agent creates or messages never runs with more permission
   than the calling thread.
6. Everything in flight survives quitting and reopening Chat.

## Non-goals (for this version)

- Running a child in its own git worktree (T3's `isolation: "worktree"`).
  Children work in the parent's checkout, as T3's default does.
- Threads on other machines (T3's linked environments) and outside MCP
  clients (T3's OAuth endpoint).
- Structured replies (`outputSchema`), attachments on launch, `freshContext`.
- T3's waking the parent when a child **asks a question**. Here the child
  shows as needing the person; see "Questions and approvals".

## Anti-goals

- **Permission creep:** any path that lets an agent get work done at a
  broader mode than its own.
- **A result cutting into a running turn uninvited**, on an agent that can't
  take it mid-turn.
- **The app freezing:** no tool call held open longer than 45 seconds; no
  blocking on the UI thread.
- **Agents spamming threads:** new top-level threads only when the person
  asked for them, enforced by instructions as T3 does.

## How Chat works today (what this builds on)

- Every agent session gets Chat's stdio MCP server `chat`
  (`crates/core/src/worktree_tool.rs`), started as `chat --worktree-tool …`
  with the calling thread's in-memory id. Calls reach the running app over a
  Unix socket and are handled in `Workspace::listen_for_worktrees`
  (`src/workspace.rs`). Browser calls already wait for an answer from the
  app, so request/answer exists.
- A prompt reaches a thread through `Thread::submit(shown, text, steer)`;
  `submit` queues (in memory, `Thread.queued`) while the thread is `Running`
  or `Waiting` and steers only when asked. `Workspace::connect` starts a
  session if the thread has none; idle sessions beyond `LIVE_SESSIONS = 4`
  are stopped and resumed on demand.
- A turn ends with `Block::TurnEnded` and an `agent::Stop` (finished,
  refused, out of tokens, cancelled) or a failure. `ThreadState`: `Idle`
  (never started, or stopped), `Running`, `Waiting` (needs the person),
  `Done`, `Failed`. `Thread` doesn't keep the `Stop` after applying it.
- Threads have an in-memory `Thread.id`, renumbered on every load, and a
  saved row id `Thread.stored`, set at first save.
- Permission lives in each agent's own **mode** setting (`Role::Mode`), named
  by the agent: Claude Code's adapter offers modes like default, accept
  edits, plan and bypass permissions; Codex's offers read only, auto and full
  access. Chat has no mode of its own above them.
- Chat already shows a provider's native subagents as cards inside a tool
  call (`ToolCall.subagent`), with their own transcript.

## Approaches considered

1. **Port T3 Code's model as-is (chosen).** Three kinds of work: new
   top-level threads, messages to existing threads (sender waits up to 45 s
   then reads), and hand-offs to children that wake the parent. Proven in
   T3, and what the user asked for.
2. **One simplified "send work" tool that always wakes the sender** (the
   earlier draft). Simpler, but not how T3 works, and it blurs "a thread I
   can follow" with "a background worker".
3. **Hold every call open until the other thread finishes.** Hits agents'
   tool timeouts and freezes the caller's turn. T3 caps waits at 45 s for
   this reason.

## Design

### Ids

Agents see **saved row ids** (`Thread.stored`), because an agent's session
outlives a restart and in-memory ids are renumbered on every load. A thread
created by a tool is saved at once so it has a row id to return. The `chat`
server keeps starting with the in-memory id; the app maps between the two.
Hand-offs get their own **task id** (a saved row), as in T3.

### Permission (port of T3's `delegatedTaskModes.ts` and `threadAccess.ts`)

T3 ranks its own runtime modes: approval-required (0) < auto-accept-edits
(1) < auto (2) < full-access (3). Chat has no runtime mode, so the rank is
read from the agent's mode setting through a table for the agents Chat
ships:

| Rank | Claude Code adapter | Codex adapter |
|---|---|---|
| 0 approval-required | default, plan | read only |
| 1 auto-accept-edits | accept edits | (none) |
| 2 auto | (none) | auto |
| 3 full-access | bypass permissions | full access |

(The builder confirms the exact mode ids each adapter reports and fills the
table from them. Plan is also T3's narrower "interaction mode": a plan-mode
caller can't make a default-mode thread.)

Rules, as in T3:
- A thread an agent **creates** (launch, create, hand-off) inherits the
  caller's rank. Asking for a broader one is refused
  (`mode_escalation_denied`). If the target agent has no mode at that rank,
  an inherited mode steps down to the broadest it has below; an explicitly
  asked one is refused.
- An agent may **send to, interrupt or cancel** a thread only if that
  thread's rank is not above the caller's; otherwise refused, with no prompt
  to the person.
- A mode Chat can't rank (an agent not in the table): it can only be
  inherited unchanged by the same agent, and only a full-access caller may
  pick one (T3's `refuseAgentModePick`).
- Cancel re-checks, in case the person raised the child's mode since.
- Writing to another thread requires the caller to be mid-turn (T3's live
  caller check), so a stale session can't act.

### New top-level threads

`thread_launch { title, message?, agent?, model?, mode? }` and
`create_threads { threads: [1..20 of { prompt?, title?, agent?, model?, mode? }] }`.

- In the caller's project, same folder and the caller's reported worktrees.
- Agent and model default to the caller's; `agent` may name another
  configured agent (with the permission rules above).
- Normal threads in the sidebar. Without a message the thread starts idle.
- The first message is sent as from the caller (see "Messages from another
  thread").
- Returns at once: thread id, title, status. **No wake**: to follow the
  thread, the caller uses `thread_wait` and `thread_read`, as in T3.

### Existing threads

- `thread_list { titleContains?, statuses?, includeChildren?, limit? (10, max 100), cursor? }`:
  the caller's project by default; id, title, status, agent, model, mode,
  parent id, whether it's sitting in `thread_wait`. Children are left out
  unless asked.
- `thread_search { query (≥2 chars), limit? (≤50) }`: titles and message text;
  thread id, title, where it matched, a snippet up to 240 characters.
  Children skipped.
- `thread_read { thread, view? (messages | activity), before?, after?, limit? (10, max 100), maxCharsPerItem? (500, max 20000), item?, textOffset? }`:
  newest first, paged; each item has its sender, text, and whether it was
  cut. The whole result is capped at 30,000 bytes. Reading a child's final
  result marks it delivered.
- `thread_send { thread, message, mode? (auto | queue | steer) }`: `auto`
  starts a turn if the thread is idle, steers if it's running and the agent
  supports steering, otherwise queues; `queue` always waits for the turn to
  end; `steer` on an idle thread is refused. Returns at once with how it was
  delivered (started, queued, steered). Sending to a child whose task is
  finished starts a new hand-off and returns its task id, as in T3.
- `thread_wait { thread, timeoutMs? (30000, max 45000) }`: returns as soon
  as the thread's turn ends or the time runs out (status, `timedOut`); idle
  returns at once. Waits on the app side without blocking the UI. If the
  thread is the caller's own child, a timeout also returns `next` (below).
- `thread_interrupt { thread, stop? }`: stops the running turn; `stop: true`
  also holds its queued messages and stops its children, like the Stop
  button.

### Hand-offs (`delegate_task`)

`delegate_task { task, title?, role? (implementation | research | review | design | test | general), agent?, model?, mode?, wait? (false), timeoutMs? (30000, max 45000) }`.

- Creates a **child thread**: linked to the parent (and the root thread),
  not listed in the sidebar. The child gets only `task`, no parent history.
  With a role other than general the prompt reads
  `Act as the ‹role› sub-agent for this task.\n\n‹task›`. Title: the given
  one or the task cut to 72 characters.
- Returns at once: task id, child thread id, status, and while it runs,
  `next`: *"Completion wakes this thread. Do not wait on it or poll it.
  Continue other work, and end your turn when none is left."*
- With `wait: true` it waits up to the timeout for the child to finish or
  need the person; a timeout doesn't cancel the child, it falls back to
  waking the parent.
- `task_status { taskId }`: the same shape, with the result once finished.
  Reading a finished result marks it delivered.
- `task_cancel { taskId, reason? }`: stops the child, its own children and
  its queued messages; drops the pending wake; keeps a result already in.

**Waking the parent** (port of T3's completion cohort):
- When a child ends (finished, failed, stopped, cancelled), its result is
  owed to the parent unless already read with `task_status`.
- Results owed to one parent are gathered into **one** message; children
  finishing while that message still waits join it.
- The message, from Chat, reads per task:
  `Delegated task ‹id› (‹title›) in child thread ‹child id› [‹status›]:\n‹result›`,
  results inline up to 16 KB in total, beyond that:
  `… [‹status›]. Use task_status with taskId ‹id› to read the result.`
- If the parent is idle it's sent at once (resuming its session). If the
  parent is mid-turn: steered in when the agent supports steering, otherwise
  queued until the turn ends.
- Owed results are saved; on reopening, Chat delivers what's owed and marks
  children cut off by quitting as stopped.

### Messages from another thread

- Every message carries a sender: the person, Chat, or a thread (row id).
  Queued messages keep it, and the queue is saved.
- The agent receiving it sees a first line:
  `[Chat: the agent in thread "‹title›" (‹id›) sent this message, not the user.]`
- The transcript shows it folded to one line, headed with the sending
  thread's title, with an "Open thread" button.

### Questions and approvals

- A child or launched thread that needs approval or asks a question shows
  as needing the person, like any thread.
- For a **child**, the parent also shows a bar above its composer:
  "Approval needed from ‹child title›" with approve and deny buttons that
  answer on the child (T3's `ChildThreadApprovals`). A question shows the
  bar with an "Open" button.
- The parent's agent can't approve anything for a child.

### Stopping, archiving, deleting

- Stopping a parent's turn stops its children's turns and holds their
  queued messages; the next message to the parent reopens them.
- A thread with running children can't be deleted or archived: "has running
  delegated tasks. Wait for them or cancel them first."
- Deleting a finished parent deletes its children with it (they aren't in
  the sidebar to find otherwise).

### UI

- **Child card** in the parent's transcript, where the `delegate_task` call
  is: status dot, title, time running; click opens the child in the side
  panel (⌘-click opens it in the main view). Built on the existing native
  subagent card.
- The child, opened, is a full thread: transcript and composer, so the
  person can steer it.
- The parent's sidebar row shows "N running" while it has running children.
- Launched threads are ordinary sidebar threads; their first message shows
  "from ‹caller›".

### Instructions to agents

Added to what Chat tells agents about its tools, adapted from T3's
`orchestrationInstructions.ts`:
- `thread_launch` and `create_threads` make new top-level threads, only when
  the user asks for a new thread. "Subagent", "delegate" and "parallel"
  never mean one.
- Use `delegate_task` for background work, another agent, or settings the
  user asked for.
- Follow a running hand-off's `next`. Don't poll it with `task_status`,
  sleep or watchers. Stop one you no longer need with `task_cancel`, never
  `thread_interrupt` on its child.
- Every new review or re-check is a new `delegate_task`, never a
  `thread_send` to an old child.
- As a child, do the work yourself; start no hand-offs unless your task
  says to. Report side findings instead of launching threads.

Like T3, there's no hard cap on children, depth or rounds; the
instructions, the live-caller check, the permission cap and the 45 s wait
ceiling are the guard.

### Saved state

Migrations add:
- on `threads`: `parent` and `root` (row ids, null for top-level), and the
  `created_by` sender;
- a `tasks` table: id, parent thread, child thread, prompt, role, status,
  result, delivery state (owed, delivered, dropped), created and ended times;
- saved queued messages with their senders, per thread;
- the turn's `Stop` (or failure) noted on the thread, so a result can say
  finished, refused, out of tokens, stopped or failed.

## Testing

- Unit tests in `worktree_tool.rs`: every tool's schema and argument checks.
- Unit tests for the permission table and rules (inherit, step down,
  refuse, unrankable).
- End-to-end tests in `src/workspace/e2e.rs`, **Mock agent only**:
  launch puts a sidebar thread with a labelled first message; send queues
  on a busy thread and is refused on a broader-mode one; wait returns on
  turn end and times out at 45 s max; a hand-off creates a hidden child, its
  finish wakes an idle parent with the result, waits behind a running parent
  that can't steer, and two finishing together arrive as one message;
  cancel stops the child and drops the wake; owed results and queued
  messages survive a save and reload; a parent with running children can't
  be deleted.
- Never touch `~/Library/Application Support/Chat`; tests use
  `CHAT_CONFIG_DIR`.

## Calls made in writing this up (check these)

- Tool names drop T3's `t3_` prefix (`thread_send`, not `t3_thread_send`).
- The permission ranking reads each agent's own mode through a table for
  Claude Code and Codex, since Chat has no mode of its own.
- Children aren't listed in the sidebar (as in T3); launched threads are.
- Deleting a finished parent deletes its hidden children.
- A child's question doesn't wake the parent (T3 does); it shows the bar
  above the parent's composer instead.
- Left out: worktrees per child, other machines, structured replies.

## Left to the builder

- Exact mode ids per adapter for the permission table.
- Wording of tool descriptions, error messages and the "N running" badge.
- Whether `create_threads` and `thread_launch` share one handler.
- Side panel details, within Chat's existing tab and panel layout.
- Build order (a sensible one: ids and saved senders, then send, read,
  list, wait, then launch, then hand-offs and wakes, then the UI pieces).
