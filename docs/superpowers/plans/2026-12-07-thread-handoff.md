# Threads That Send Work and Talk to Each Other — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Chat's agents T3 Code's thread tools: launch new threads, list/search/read/send/wait/interrupt existing ones, and hand tasks to hidden child threads that wake the parent when done.

**Architecture:** The tools are added to Chat's existing stdio MCP server (`chat --worktree-tool`), parsed in a new `crates/core/src/thread_tool.rs`, and forwarded over the existing Unix socket as `Message::Threads`, answered like browser calls. The app handles them in new `src/workspace/threads.rs` (thread tools) and `src/workspace/tasks.rs` (hand-offs and wakes). Permission ranking lives in `crates/core/src/rank.rs`. The maintainer's agent handoff digest (`model::brief`) is reused.

**Tech Stack:** Rust 2024, GPUI, ACP agents, rusqlite with SQL migrations in `migrations/`.

**Spec:** `docs/superpowers/specs/2026-12-05-thread-handoff-design.md`

## Global Constraints

- Ids agents see are saved row ids (`Thread.stored`, `i64`), never `Thread.id`.
- No tool call is held open longer than 45 s; `timeoutMs` defaults to 30000, max 45000.
- `thread_read` results are capped at 30,000 bytes; `maxCharsPerItem` default 500, max 20000; `limit` default 10, max 100.
- `thread_search` query ≥ 2 characters, `limit` ≤ 50, snippets ≤ 240 characters.
- `create_threads` takes 1 to 20 threads. Child title: given, or task cut to 72 characters.
- Wake results inline up to 16 KB in total.
- The sender line is exactly: `[Chat: the agent in thread "‹title›" (‹id›) sent this message, not the user.]`
- `next` is exactly: `Completion wakes this thread. Do not wait on it or poll it. Continue other work, and end your turn when none is left.`
- Wake text per task: `Delegated task ‹id› (‹title›) in child thread ‹child id› [‹status›]:\n‹result›`; overflow: `… [‹status›]. Use task_status with taskId ‹id› to read the result.`
- Role prompt: `Act as the ‹role› sub-agent for this task.\n\n‹task›` unless role is general.
- Ranks: approval-required 0 < auto-accept-edits 1 < auto 2 < full-access 3.
- Tests use the Mock agent only and `CHAT_CONFIG_DIR`; never the real `~/Library/Application Support/Chat`.
- Follow the maintainer's style: plain-English why-comments, sentence-like names, behaviour-named tests, `type(area): …` commit titles.
- Ship as small PRs: Tasks 1–3, 4–5, 6, 7–8, 9–12. Rebase on `upstream/main` before each.

## Review Focus

1. **A thread removed from memory mid-wait** (project removed while `thread_wait` runs): the waiter must answer "thread no longer exists", not hang until 45 s or panic. Test in Task 5.
2. **A parent that is itself unloaded** (`Thread.unloaded`) when its child finishes: the wake must load and connect it, not drop the result. Test in Task 8.
3. **Quitting while a hand-off runs, then reopening:** the child shows stopped and the parent is woken once with `[stopped]`, not twice and not never. Test in Task 8.
4. **An agent passing a thread id from another project, or its own id, to `thread_send`:** refused with a clear message. Test in Task 5.
5. **Two children finishing in the same frame while the parent can't steer:** exactly one queued wake message holding both. Test in Task 8.

---

### Task 1: Senders, links and saved queues in the model

**Files:**
- Modify: `crates/core/src/model.rs` (Message, QueuedMessage, Thread, `submit`, `prompt`)
- Create: `migrations/20261207120000_thread_links.sql`
- Modify: `crates/core/src/store.rs` (write and read the new columns)

**Interfaces:**
- Produces:
  - `pub enum Sender { Person, Chat, Thread { id: i64, title: String } }` (serde, `Default = Person`).
  - `Message { text, at, #[serde(default)] from: Sender }`.
  - `QueuedMessage { shown, prompt, steer, pub from: Sender }`, serde-saved.
  - `pub enum TurnOutcome { Finished, Refused, OutOfTokens, Stopped, Failed(String) }`.
  - `Thread` gains `pub parent: Option<i64>`, `pub root: Option<i64>`, `pub hidden: bool`, `pub last_mode: Option<String>`, `pub last_outcome: Option<TurnOutcome>`, `pub turn_senders: Vec<Sender>` (senders of the messages that started the running turn).
  - `pub fn sender_line(id: i64, title: &str) -> String` (exact text in Global Constraints).
  - `Thread::submit_from(&mut self, from: Sender, shown, prompt: String, steer: bool)`; `submit` calls it with `Sender::Person`.

- [ ] **Step 1: Write failing tests in `model.rs` tests**
  - `a_message_from_another_thread_tells_the_agent_who_sent_it`: `submit_from(Sender::Thread{id:7,title:"Plan".into()}, "hi", "hi".into(), false)` on an idle thread sends `Command::Prompt` whose text starts with `[Chat: the agent in thread "Plan" (7) sent this message, not the user.]\n\nhi`, and the pushed `Block::User` has `from == Sender::Thread{..}`.
  - `queued_messages_keep_their_sender`: on a `Running` thread, two `submit_from` (Person, then Thread 7); when the turn ends and both go as one turn, `turn_senders == [Person, Thread 7]`.
  - `a_turn_notes_how_it_ended`: applying `TurnEnded(Ok(Stop::Limit))` sets `last_outcome == Some(OutOfTokens)`; `Stop::Finished` → `Finished`; `Err(..)` → `Failed(text)`.
- [ ] **Step 2: Run** `cargo test -p chat-core model::tests::a_message_from` — expect compile failure.
- [ ] **Step 3: Implement.** The sender line goes before any pending handoff brief. Old saved messages without `from` deserialize as `Person`.
- [ ] **Step 4: Migration** `20261207120000_thread_links.sql`:
  ```sql
  ALTER TABLE threads ADD COLUMN parent INTEGER;
  ALTER TABLE threads ADD COLUMN root INTEGER;
  ALTER TABLE threads ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE threads ADD COLUMN last_mode TEXT;
  ALTER TABLE threads ADD COLUMN queued TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE tasks (
      id INTEGER PRIMARY KEY,
      parent INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      child INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      prompt TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'general',
      status TEXT NOT NULL,
      result TEXT,
      delivery TEXT NOT NULL DEFAULT 'owed',
      created_at INTEGER NOT NULL,
      ended_at INTEGER
  );
  ```
  Store writes/reads `parent`, `root`, `hidden`, `last_mode`, `queued` (JSON of `QueuedMessage`). Hidden threads stay in `project.threads` (a save deletes rows missing from it).
- [ ] **Step 5: Store test** `links_and_queued_messages_survive_a_save_and_load` in `store.rs` tests: save a thread with `parent: Some(1)`, `hidden: true`, `last_mode: Some("plan")`, one queued message from Thread 1; load; all equal.
- [ ] **Step 6: Run** `cargo test -p chat-core` — new tests pass, nothing else breaks.
- [ ] **Step 7: Commit** `feat(model): note who sent each message, and keep thread links and queues across restarts`

### Task 2: Thread tools in the MCP server

**Files:**
- Create: `crates/core/src/thread_tool.rs`
- Modify: `crates/core/src/worktree_tool.rs` (`Message`, `answer`, `handle`), `crates/core/src/lib.rs`

**Interfaces:**
- Produces:
  - `#[serde(tag = "call", rename_all = "snake_case")] pub enum ThreadCall` with variants `List { title_contains: Option<String>, statuses: Vec<String>, include_children: bool, limit: usize, cursor: Option<String> }`, `Search { query: String, limit: usize }`, `Read { thread: i64, view: ReadView, before: Option<i64>, after: Option<i64>, limit: usize, max_chars_per_item: usize, item: Option<i64>, text_offset: Option<usize> }`, `Send { thread: i64, message: String, mode: SendMode }`, `Wait { thread: i64, timeout_ms: u64 }`, `Interrupt { thread: i64, stop: bool }`, `Launch(NewThread)`, `Create { threads: Vec<NewThread> }`, `Delegate(Delegate)`, `TaskStatus { task: i64 }`, `TaskCancel { task: i64, reason: Option<String> }`.
  - `pub enum ReadView { Messages, Activity, Brief }`, `pub enum SendMode { Auto, Queue, Steer }`, `pub enum Context { None, Brief }`.
  - `pub struct NewThread { title: Option<String>, message: Option<String>, agent: Option<String>, model: Option<String>, mode: Option<String>, context: Context }`.
  - `pub struct Delegate { task: String, title: Option<String>, role: Role, agent, model, mode: Option<String>, context: Context, wait: bool, timeout_ms: u64 }`, `pub enum Role { Implementation, Research, Review, Design, Test, General }`.
  - `pub fn describe() -> Vec<serde_json::Value>` (tool list, names without `t3_`), `pub fn parse(name: &str, args: &Value) -> Option<Result<ThreadCall, String>>`, `pub const INSTRUCTIONS: &str`.
  - `worktree_tool::Message::Threads { thread: usize, call: ThreadCall }`, answered through the existing `Answer` / `BrowserReply` path.

- [ ] **Step 1: Failing tests in `thread_tool.rs`**
  - `every_thread_tool_is_listed`: `describe()` names are exactly `thread_list, thread_search, thread_read, thread_send, thread_wait, thread_interrupt, thread_launch, create_threads, delegate_task, task_status, task_cancel`.
  - `limits_are_clamped_and_defaults_filled`: `thread_wait` with `timeoutMs: 90000` → `Wait { timeout_ms: 45000 }`; omitted → `30000`; `thread_read` with `limit: 500` → `100`, `maxCharsPerItem: 50000` → `20000`.
  - `bad_arguments_say_what_to_fix`: `thread_search { query: "a" }` → `Err` mentioning 2 characters; `create_threads { threads: [] }` and 21 entries → `Err`; `thread_send` without `message` → `Err("`message` is required.")`; `delegate_task` with `role: "boss"` → `Err`.
  - In `worktree_tool.rs` tests: `tools/list` includes the thread tools; `initialize` result has `"instructions"` equal to `thread_tool::INSTRUCTIONS`.
- [ ] **Step 2: Run** `cargo test -p chat-core thread_tool` — fails to compile.
- [ ] **Step 3: Implement.** `handle` routes names from `thread_tool::parse` to a `send_threads(socket, thread, call)` that works like `send_browser`. `INSTRUCTIONS` carries the five rules from the spec's "Instructions to agents".
- [ ] **Step 4: Run** `cargo test -p chat-core` — passes.
- [ ] **Step 5: Commit** `feat(tools): offer agents T3-style thread tools over the chat MCP server`

### Task 3: Permission ranks

**Files:**
- Create: `crates/core/src/rank.rs`; Modify: `crates/core/src/lib.rs`

**Interfaces:**
- Produces:
  - `#[derive(PartialOrd, Ord)] pub enum Rank { ApprovalRequired, AutoAcceptEdits, Auto, FullAccess }`.
  - `pub fn rank(agent: &AgentSpec, mode: &str) -> Option<Rank>`: Claude adapter `default`, `plan` → ApprovalRequired; `acceptEdits` → AutoAcceptEdits; `bypassPermissions` → FullAccess. Codex adapter `read-only` → ApprovalRequired; `auto` → Auto; `full-access` → FullAccess. Others → `None`. (Confirm ids against each adapter's reported modes; adjust the table, not the rules.)
  - `pub fn child_mode(caller: (&AgentSpec, &str), target: &AgentSpec, target_modes: &[String], asked: Option<&str>) -> Result<String, String>`.
  - `pub fn may_touch(caller: (&AgentSpec, &str), target: (&AgentSpec, &str)) -> bool`.
  - `pub fn is_plan(agent: &AgentSpec, mode: &str) -> bool`.

- [ ] **Step 1: Failing tests** in `rank.rs`:
  - `a_child_inherits_its_callers_rank`: Claude `acceptEdits` caller, Claude target, none asked → `"acceptEdits"`.
  - `asking_for_more_than_the_caller_is_refused`: Claude `default` caller asks `bypassPermissions` → `Err` containing `mode_escalation_denied`.
  - `an_inherited_mode_steps_down_on_another_agent`: Claude `acceptEdits` caller, Codex target with `["read-only","auto","full-access"]`, none asked → `"read-only"`; asked `"auto"` → `Err`.
  - `an_unrankable_mode_only_carries_to_the_same_agent`: custom agent mode `"yolo"` → same agent, none asked → `"yolo"`; to Claude → `Err`; a full-access caller may ask `"yolo"`.
  - `plan_cannot_make_a_default_thread`: Claude `plan` caller asking `default` → `Err`.
  - `a_thread_above_the_caller_cannot_be_touched`: `may_touch((claude,"default"), (claude,"bypassPermissions")) == false`; equal ranks → true.
- [ ] **Step 2: Run** `cargo test -p chat-core rank` — fails.
- [ ] **Step 3: Implement** per the spec's Permission section (port of T3 `delegatedTaskModes.ts`).
- [ ] **Step 4: Run** — passes. **Step 5: Commit** `feat(rank): rank agents' permission modes so created threads never exceed their caller`

*Open PR 1 (Tasks 1–3).*

### Task 4: List, search and read

**Files:**
- Create: `src/workspace/threads.rs`; Modify: `src/workspace.rs` (`listen_for_worktrees` routes `Message::Threads`, a `thread_by_stored(&self, i64) -> Option<(usize, usize)>`), `crates/core/src/model.rs` (split `brief` into `pub fn digest(blocks, plan) -> String` and the `<handoff>` wrapper; `brief` output unchanged)

**Interfaces:**
- Consumes: Task 1 `Sender`, `Thread.parent/hidden`; Task 2 `ThreadCall`; Task 3 none.
- Produces: `Workspace::on_thread_call(&mut self, thread: usize, call: ThreadCall, answer: Answer, cx: &mut Context<Self>)`; replies are JSON text in `BrowserReply::text`; errors via `BrowserReply::error`.

- [ ] **Step 1: Failing tests**
  - `model.rs`: `the_handoff_brief_is_unchanged_by_the_split` (existing `brief` test expectations still hold) and `a_digest_has_no_handoff_wording` (`digest` doesn't contain `<handoff>`).
  - `e2e.rs` `lists_searches_and_reads_threads`: boot, create threads "Alpha" (blocks: User "find the bug", Text "found it in parser") and "Beta", plus a hidden child of Alpha. Call `on_thread_call` from Alpha's in-memory id with `List{..}` → JSON lists Alpha and Beta with `parent: null`, not the child; with `include_children: true` the child appears with `parent` = Alpha's row id. `Search{query:"parser"}` → one match, `source: "assistant"`, snippet contains `parser`. `Read{thread: alpha, view: Messages, limit: 1}` → one item, newest first, `hasMore: true`; `view: Brief` → text contains `**User:** find the bug`. A `Read` of a 40 KB message → total reply ≤ 30,000 bytes and `textTruncated: true`.
- [ ] **Step 2: Run** `cargo test --bin chat lists_searches_and_reads_threads` — fails.
- [ ] **Step 3: Implement** in `threads.rs`. Ids are row ids; a thread without one is saved first. Scope is the caller's project.
- [ ] **Step 4: Run** — passes. **Step 5: Commit** `feat(threads): let agents list, search and read the project's threads`

### Task 5: Send, wait and interrupt

**Files:** Modify: `src/workspace/threads.rs`, `src/workspace.rs` (turn-end hook calls `self.on_turn_end(id, cx)`; `Workspace` gains `thread_waits: Vec<ThreadWait>`)

**Interfaces:**
- Consumes: Task 1 `submit_from`, `last_outcome`; Task 3 `may_touch`.
- Produces: `struct ThreadWait { target: i64, answer: Answer, deadline: Instant }`; `fn on_turn_end(&mut self, thread: usize, cx)` (later tasks add to it); `fn thread_mode(&self, t: &Thread) -> Option<String>` (live mode setting, else `last_mode`, else agent default).

- [ ] **Step 1: Failing e2e tests**
  - `sends_to_a_thread_and_waits_for_its_reply`: Mock agent in "Beta"; from "Alpha" (mid-turn: set `Running`), `Send{thread: beta, message: "hi", mode: Auto}` → `delivery: "started"`, Beta's first block is `Block::User` with `from = Thread{alpha}`; then `Wait{thread: beta, timeout_ms: 45000}` answers when Beta's turn ends with `timedOut: false`.
  - `a_busy_thread_queues_and_steer_on_idle_is_refused`: Beta running → `Send{mode: Queue}` → `"queued"`; Beta idle → `Send{mode: Steer}` → error `no running turn`.
  - `sends_are_refused_where_they_should_be`: to own id, to an unknown id, to a thread in another project, to a thread with a higher-ranked mode, or from a caller that isn't mid-turn → each an error naming why.
  - `a_wait_ends_when_its_thread_goes_away` (Review Focus 1): start `Wait`, remove Beta's project → answer `thread no longer exists` before the deadline.
  - `a_wait_times_out`: `Wait{timeout_ms: 1}` on a running thread → `timedOut: true`.
  - `interrupt_stops_the_turn`: `Interrupt{stop: false}` on running Beta → Beta gets `Command::Cancel`; `stop: true` also clears its queue.
- [ ] **Step 2: Run** — fails. **Step 3: Implement.** Waits are answered from `on_turn_end` and a timer task; never block the UI thread.
- [ ] **Step 4: Run** — passes. **Step 5: Commit** `feat(threads): let agents message a thread, wait for its reply, and stop it`

*Open PR 2 (Tasks 4–5).*

### Task 6: Launch and create threads

**Files:** Modify: `src/workspace/threads.rs`, `src/workspace.rs` (`start_thread` accepts agent, picks and title)

**Interfaces:**
- Consumes: Task 3 `child_mode`; `starting_picks(project, agent)`; `model::digest`.
- Produces: `fn new_thread_for(&mut self, caller: usize, spec: &NewThread, hidden: bool, parent: Option<i64>, cx) -> Result<(usize, i64), String>` (returns in-memory index and row id), reused by Task 7.

- [ ] **Step 1: Failing e2e tests**
  - `launches_a_thread_in_the_sidebar`: from Alpha, `Launch{title: "Docs", message: "write docs"}` → new visible thread "Docs", saved (row id returned), first `Block::User.from == Thread{alpha}`, same agent and folder as Alpha.
  - `creates_several_threads_at_once`: `Create` with 3 entries → 3 threads; 0 or 21 refused by Task 2.
  - `a_launched_thread_on_another_agent_starts_on_its_picks`: `agent: "Codex"` → thread uses Codex, picks equal `starting_picks(project, codex)` with mode from `child_mode`.
  - `launch_with_brief_context_carries_the_callers_digest`: `context: Brief` → the prompt sent starts with the sender line, then contains Alpha's digest, then the message.
  - `picks_for_created_threads_are_not_saved_to_codex`: after launching a Codex thread at full access, settings' saved Codex default is unchanged.
- [ ] **Step 2–4:** run (fail), implement, run (pass).
- [ ] **Step 5: Commit** `feat(threads): let agents start new threads when asked, on any agent within their permission`

*Open PR 3 (Task 6).*

### Task 7: Hand-offs (`delegate_task`, `task_status`, `task_cancel`)

**Files:** Create: `src/workspace/tasks.rs`; Modify: `crates/core/src/store.rs` (tasks rows), `src/workspace.rs` (`Workspace.tasks: Vec<Task>`)

**Interfaces:**
- Consumes: Task 6 `new_thread_for`; Task 2 `Delegate`.
- Produces: `pub struct Task { id: i64, parent: i64, child: i64, prompt: String, role: Role, status: TaskStatus, result: Option<String>, delivery: Delivery, created_at: i64, ended_at: Option<i64> }`; `enum TaskStatus { Running, Waiting, Completed, Failed, Cancelled, Stopped }`; `enum Delivery { Owed, Delivered, Dropped }`; `fn task_snapshot(&self, task: &Task) -> serde_json::Value` (T3's shape: `taskId, childThreadId, status, summary, hasPendingQuestion, pendingApproval, waitTimedOut, next?`).

- [ ] **Step 1: Failing e2e tests**
  - `delegating_starts_a_hidden_child`: `Delegate{task: "review parser", role: Review}` → a hidden thread (not in sidebar list) with `parent = alpha`, `root = alpha`, title `review parser`, prompt `Act as the review sub-agent for this task.\n\nreview parser` after the sender line; reply has `next` equal to the exact text.
  - `a_long_task_title_is_cut_to_72_characters`.
  - `task_status_reads_and_marks_the_result_delivered`: after child finishes, `TaskStatus` → `status: "completed"`, `summary` = child's last reply; task `delivery == Delivered`.
  - `cancel_stops_the_child_and_drops_the_wake`: `TaskCancel` → child gets `Command::Cancel`, its queue cleared, `delivery == Dropped`; refused if the person raised the child's mode above the caller's.
  - `wait_mode_returns_the_result_or_falls_back_to_waking`: `wait: true, timeout_ms: 45000` returns the summary when the child finishes; with `timeout_ms: 1` returns `waitTimedOut: true` and `next`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(tasks): let agents hand a task to a child thread and check on or cancel it`

### Task 8: Waking the parent

**Files:** Modify: `src/workspace/tasks.rs`, `src/workspace.rs` (`on_turn_end`, startup recovery)

**Interfaces:**
- Consumes: Task 7 `Task`; Task 1 `last_outcome`, `submit_from(Sender::Chat, …)`.
- Produces: `fn deliver_owed(&mut self, parent: i64, cx)`; `fn recover_tasks(&mut self, cx)` at startup.

- [ ] **Step 1: Failing e2e tests**
  - `a_finished_child_wakes_an_idle_parent`: child ends `Finished` → parent gets one `Block::User` from `Sender::Chat` whose prompt is `Delegated task ‹id› (review parser) in child thread ‹child› [completed]:\n‹reply›`.
  - `a_busy_parent_gets_the_result_after_its_turn` (Mock can't steer): parent running → result queued, sent when parent's turn ends.
  - `children_finishing_together_arrive_as_one_message` (Review Focus 5).
  - `results_over_16kb_point_to_task_status`.
  - `a_failed_or_stopped_child_says_so`: `[failed]` with the reason; `[stopped]`.
  - `an_unloaded_parent_is_woken` (Review Focus 2).
  - `owed_results_survive_a_restart` (Review Focus 3): save with a running child and an owed result; reload → child `Stopped`, parent woken exactly once.
  - `stopping_the_parent_stops_its_children`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(tasks): wake the parent with its children's results, once, even across restarts`

*Open PR 4 (Tasks 7–8).*

### Task 9: Messages from another thread, shown

**Files:** Modify: `src/workspace/transcript.rs` (User block rendering), `src/workspace/remote.rs` (phone view: `from` field)

- [ ] **Step 1: Failing test** `a_message_from_another_thread_shows_who_sent_it_and_opens_it` (e2e): a `Block::User` from Thread "Alpha" renders a row with `debug_selector` `"from-thread"` containing `Alpha`; clicking `"open-sender"` selects Alpha.
- [ ] **Step 2–4:** run, implement (folded to one line, sender title, "Open thread" button), run.
- [ ] **Step 5: Commit** `feat(transcript): show which thread sent a message, with a way back to it`

### Task 10: Child card and child tab

**Files:** Create: `src/workspace/child_tab.rs`; Modify: `src/workspace.rs` (`TabKind::Thread(i64)`, a composer per open child tab), `src/workspace/transcript.rs` (`delegate_task` tool call renders a card), `src/workspace/chat.rs` (factor transcript body so it takes a thread index)

- [ ] **Step 1: Failing e2e tests**
  - `a_child_card_opens_the_child_beside_the_parent`: the parent's `delegate_task` tool call renders `"child-card"` with title and status; click → a `TabKind::Thread(child)` tab opens beside the chat while the parent stays current; ⌘-click selects the child in the main view.
  - `typing_in_a_child_tab_sends_to_the_child`: set the child tab's composer to "go on", submit → child gets `Block::User` from `Person`; the parent's composer is untouched.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(chat): open a child thread beside its parent, with its own composer`

### Task 11: Approval bar and running badge

**Files:** Modify: `src/workspace/chat.rs` (bar above the composer), `src/workspace/chrome.rs` (sidebar row badge)

- [ ] **Step 1: Failing e2e tests**
  - `a_childs_approval_shows_above_the_parents_composer`: child in `Waiting` on a `Block::Permission` → parent shows `"child-approval"` with the child's title; clicking approve answers the child's permission; a question shows an `"open-child"` button instead.
  - `a_parent_row_says_how_many_children_run`: two running children → sidebar row text contains `2 running`.
- [ ] **Step 2–4:** run, implement, run.
- [ ] **Step 5: Commit** `feat(chat): answer a child's approvals from its parent, and show running children in the sidebar`

### Task 12: Instructions reach every agent

**Files:** Modify: `crates/core/src/agent.rs` (`SESSION_PROMPT` gains `thread_tool::INSTRUCTIONS`)

- [ ] **Step 1: Failing test** in `agent.rs`: `the_session_prompt_carries_the_thread_rules` — `SESSION_PROMPT` contains `only when the user asks for a new thread` and `do the work yourself`.
- [ ] **Step 2–4:** run, implement, run. Full suites: `cargo test -p chat-core`, `cargo test --bin chat` (only `keeps_a_terminal_per_folder` may fail, as on main).
- [ ] **Step 5: Commit** `feat(agent): tell every agent when to use the thread tools`

*Open PR 5 (Tasks 9–12).*
