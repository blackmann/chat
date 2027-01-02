# End-to-end tests

The real app, driven as a person drives it: a debug build of the Tauri binary with the built interface inside it, a settings folder and Git projects made for each test, and the stand-in agent (`scripts/mock-agent.py`). Tests reach the app through its debug socket (`src-tauri/src/debug.rs`), which runs JavaScript in a window's interface, so clicks, keys and drags are events dispatched in the page. Nothing moves the system's pointer, types on its keyboard or takes focus (`CHAT_NO_FOCUS=1`), so the suite can run while you work.

```sh
pnpm test:e2e                 # build (interface into e2e/.dist, app into target/e2e), then run everything
pnpm test:e2e:run             # run on the last build
pnpm test:e2e:run git.e2e.ts -t "submodule"   # one file, one test
```

The build is apart from `tauri dev`'s (`CARGO_TARGET_DIR=target/e2e`), and the interface is compiled into the binary, so rebuild after changing either side. Unit tests (`pnpm test`) never see these files.

Tests that need `rust-analyzer` skip when it isn't on the `PATH`. Language servers are otherwise turned off (`serversOff()`), since opening a file would start or download one. Nothing reaches the real Trash or clipboard: debug builds move trashed files into `CHAT_TEST_TRASH_DIR` (set by the harness to a folder of the test's own), and every page gets a stand-in clipboard (`harness/page.ts`).

## How it's put together

| | |
|---|---|
| `harness/app.ts` | `App` (launch, `windows()`, `newWindow()`, `relaunch()`, `quit()`) and `Page`, one window's interface (`eval`, `evalAsync`, `wait`, `see`, `gone`, `seeText`, `click`, `fill`, `type`, `key`, `menu`, `invoke`). |
| `harness/page.ts` | The library installed in the page as `window.__e2e`: clicks, hovers, keys, CodeMirror typing, text selection. |
| `harness/fixture.ts` | Temporary folders, Git repositories, the demo project, `settings.json`. |
| `harness/index.ts` | `start()` (the app on a fresh demo project) and the moves most tests make: `send`, `allow`, `settled`, `turn`. |
| `harness/tools.ts` | The thread tools, called over the app's tool socket as an agent's tool server calls them. |
| `agents/plain-agent.py` | The stand-in agent without steering, for results held until a turn ends. |
| `dev/up.ts`, `dev/poke.ts` | For writing tests: keep an app up and run JavaScript in it from a shell. |

The debug socket takes, per connection, a webview's label on the first line and a script after it; `!menu <item> [window]` picks a menu bar item, `!windows` lists windows and webviews, `!quit` leaves as ⌘ Q does.

Things to know when writing a test:

- A function given to `page.eval` runs in the webview: it can't use anything from outside itself, and gives back JSON.
- A made-up key press reaches handlers but never types: use `page.type` for CodeMirror (composer, editors, commit box) and `page.fill` for inputs.
- The window isn't in front, so `document.hasFocus()` is false; `editor-moves.ts` has `inFront(page)` for what depends on it.
- A closed side panel stays in the page: check `.app[data-right-shown="true"]`, not visibility.
- Never click what opens a native dialog or the browser (folder pickers, `openUrl`); `__TAURI_INTERNALS__.invoke` can't be replaced.
- Every app a run starts is stopped when the run ends, whatever happened to its test (`harness/global-setup.ts`).
- A known bug is a `test.fails` with the bug in a comment: it turns red when the bug is fixed, and then becomes a plain test.

## The old suite, test by test

Every test of the GPUI app's `src/workspace/e2e.rs`, in its order, and where its behaviour is tested now.

| Old test | New test | Notes |
|---|---|---|
| `drives_code_review_with_rust_analyzer` | `code-review.e2e.ts` › drives code review with rust-analyzer *(needs rust-analyzer)* | Partial: no window resize, Restart Server, idle shutdown or "gopls not found" (this app installs servers itself). |
| `scrolls_the_terminal_with_its_bar` | `terminal.e2e.ts` › scrolls back through its history with the bar, and down again with the wheel |  |
| `finds_in_the_terminal` | `terminal.e2e.ts` › ⌘ F over it finds in its output, ↵ steps through the matches and esc gives focus back |  |
| `keeps_a_terminal_per_folder` | `terminal.e2e.ts` › each folder of a project has its own terminal tab, and closing one leaves the other's shell running |  |
| `offers_other_editors` | `files.e2e.ts` › a file's header and a row's menu offer the editors on this machine | Partial: checked against the editors on this machine; stand-in editors can't be injected. |
| `offers_icons_found_in_the_project` | `files.e2e.ts` › a project's menu offers the pictures in its files as its icon |  |
| `detaches_a_file_into_its_own_window` | `popouts.e2e.ts` › a file's tab goes out to a window of its own, and comes back |  |
| `popout_windows_hold_tabs` | `popouts.e2e.ts` › a window holds several tabs: files dropped in, threads, and closes with its last<br>`popouts.e2e.ts` › a file open in a main-window tab, dropped on a window, moves there *(known bug)* | Partial: tear-off needs an OS drag (skipped). |
| `files_dragged_within_the_page_move` | `files.e2e.ts` › a row dragged within the page moves; a file from elsewhere is copied in |  |
| `new_window_holds_a_new_thread` | `popouts.e2e.ts` › New Window holds a new thread, and what's typed there goes to it<br>`popouts.e2e.ts` › New Thread in the main window doesn't take a window's blank thread *(known bug)* |  |
| `edits_and_saves_files` | `editor.e2e.ts` › saves as the settings say, and marks a file changed on disk under unsaved edits |  |
| `finds_in_the_file_showing` | `editor.e2e.ts` › ⌘ F finds in the file showing, and in the thread on the chat |  |
| `decorates_the_editor` | `editor.e2e.ts` › draws Git's change bars, picks lines for the chat, and has a right-click menu<br>`editor.e2e.ts` › ⌘ L comments on lines picked in the gutter (the editor swallows the key) *(skipped)* | Partial: the comment box is opened with the gutter's +; cut and paste use a stand-in clipboard. |
| `blame_leads_to_the_commit_graph` | `editor.e2e.ts` › blame's card leads to the commit graph, its files and their diffs |  |
| `typing_fills_the_composer` | `chat.e2e.ts` › typing with nothing focused starts the message in the composer |  |
| `commit_field_takes_typing_beside_the_chat` | `git.e2e.ts` › the commit field takes the caret and the typing while the chat shows |  |
| `submodule_opens_from_its_row` | `git.e2e.ts` › shows as one row in its parent, and opens from it as a repository of its own |  |
| `composer_chips_edit_as_one_piece` | `composer.e2e.ts` › a chip edits as one piece |  |
| `annotation_chips_follow_their_pins` | `composer.e2e.ts` › annotation chips follow their pins<br>`composer.e2e.ts` › a swapped chip leaves the caret alone, and one taken out takes its space (known bug) *(known bug)* |  |
| `image_chips_preview_on_hover` | `composer.e2e.ts` › an image's chip previews it on hover, in the composer and once sent |  |
| `selects_text_in_code_panes` | `editor.e2e.ts` › selects text in a file and in a diff | Partial: ⌘ C needs the system clipboard (skipped). |
| `long_diffs_draw_only_what_shows` | `editor.e2e.ts` › a long one draws only the rows in view, wherever it's scrolled to |  |
| `change_tabs_follow_staging` | `git.e2e.ts` › a change's tab follows it from unstaged to staged and back |  |
| `syncs_and_settles_conflicts` | `git.e2e.ts` › a pull that stops on a conflict is settled from the Changes page and pushed |  |
| `offers_a_pull_request_after_a_push` | `git.e2e.ts` › a push off the main branch offers its pull request; a push of main offers nothing | Partial: the offer and its button are checked, the button isn't clicked (it opens the real browser). |
| `answers_the_agents_questions` | `chat.e2e.ts` › a question card is answered by pointer |  |
| `answers_the_agents_questions_from_the_keyboard` | `chat.e2e.ts` › a question card is answered from the keyboard, and Escape skips one |  |
| `comments_on_the_transcript` | `chat.e2e.ts` › text picked in the transcript is commented on, and stays marked<br>`chat.e2e.ts` › the comment box takes the keys as it opens (known bug) *(known bug)* |  |
| `finds_text_in_the_thread` | `chat.e2e.ts` › ⌘ F finds text in the thread, stepping through matches and wrapping |  |
| `a_long_thread_lays_out_only_what_is_in_view` | `chat.e2e.ts` › a long thread draws only the rows in view, and find reaches the rest<br>`chat.e2e.ts` › a match in a row that was never drawn is lit once the view reaches it (known bug) *(known bug)* |  |
| `threads_keep_their_scroll_place` | `chat.e2e.ts` › threads keep their scroll place *(known bug)* |  |
| `tabs_come_back_after_a_restart` | `restart.e2e.ts` › come back after a restart, in order, without the one whose file is gone |  |
| `threads_load_when_opened` | `chat.e2e.ts` › threads come back, each read in when it's opened<br>`restart.e2e.ts` › after a restart the thread on show is there, and another is read in when opened | Partial: what's held in memory isn't the interface's to show; checks the transcript appears and the replay is dropped. |
| `restart_resumes_the_last_project_and_thread` | `restart.e2e.ts` › a restart opens on the project and thread that were on show |  |
| `search_results_open_at_their_paragraph` | `launcher.e2e.ts` › a search result opens its thread at the paragraph, lit |  |
| `finds_files_by_name` | `files.e2e.ts` › ⌘ ⇧ O finds files by name |  |
| `searches_the_project_in_a_tab` | `launcher.e2e.ts` › ⌘ ⇧ F searches every file, steps through matches, and replaces them all |  |
| `searches_and_closes_settings` | `settings.e2e.ts` › ⌘ , opens settings in one window; it searches, folds and closes on Escape |  |
| `opens_the_usage_widget` | `settings.e2e.ts` › the rail's ring opens the usage widget beside it |  |
| `counts_turns_on_the_dashboard` | `settings.e2e.ts` › the dashboard counts a turn: tokens, cost, models, tools, lines and approvals |  |
| `plays_a_pin_mission_from_the_rail` | `settings.e2e.ts` › a PIN mission is accepted, hidden, asked for after a turn, and missed twice |  |
| `drags_files_into_folders` | `files.e2e.ts` › Finder's files land in the folder they're over, which opens when rested on |  |
| `makes_files_and_folders_from_the_files_page` | `files.e2e.ts` › new files and folders are named where they're asked for |  |
| `drags_a_file_to_another_folder` | `files.e2e.ts` › a row dragged onto a folder moves there, and what's open follows | Partial: unsaved text following the moved file isn't covered. |
| `trashes_files_from_the_files_page` | `files.e2e.ts` › ⌘ ⌫ sends the picked row to the Trash once confirmed, and closes what was open on it | Partial: refusing to trash the project's own folder isn't covered. |
| `pins_files` | `files.e2e.ts` › a file pinned from the Files page sits beside the chat and survives closing |  |
| `adds_a_project_from_the_rail` | `settings.e2e.ts` › the rail's plus opens the new project popover beside it; a project of two folders is added | Partial: the popover is driven, the project is added through `add_project` (folders come only from the native picker). |
| `adding_an_existing_projects_folder_leaves_it_be` | `settings.e2e.ts` › adding a folder that's already a project's makes another project and leaves that one be | Through the backend commands. |
| `opening_a_folder_from_the_terminal_adds_or_selects_its_project` | `terminal.e2e.ts` › a folder opened with the app (`chat <folder>`) becomes a project once, and is the one shown | Partial: the macOS open event can't be sent; the test does what `startup.rs` does on one. |
| `serves_a_paired_phone` | `settings.e2e.ts` › the phone button opens the devices popover over the rail, off until turned on | Partial: the protocol is `src-tauri/tests/remote.rs::serves_a_paired_phone`; here only the devices popover. |
| `drops_files_into_chat` | `chat.e2e.ts` › files dropped on the chat land in the composer as chips |  |
| `launches_from_command_k` | `launcher.e2e.ts` › ⌘ K goes to an open tab, runs a command, and closes on Escape |  |
| `finds_symbols_from_command_k` | `launcher.e2e.ts` › # finds the project's symbols and @ the file's, through rust-analyzer *(needs rust-analyzer)* | Partial: the 5,000-symbol list is a todo. |
| `panels_give_focus_back` | `chat.e2e.ts` › the find bar and the launcher take the keys, and the find bar gives them back<br>`chat.e2e.ts` › closing the launcher gives the keys back to the composer (known bug) *(known bug)* |  |
| `working_threads_list_on_hover` | `chat.e2e.ts` › resting on the working mark lists the busy threads, the one waiting first |  |
| `copies_text_selected_in_the_thread` | `chat.e2e.ts` › a paragraph in the thread can be selected | Partial: the selection is checked; ⌘ C is the webview's own and needs the system clipboard. |
| `lists_searches_and_reads_threads` | `thread-tools.e2e.ts` › lists, searches and reads the project's threads | Partial: the read's byte cap isn't checked. |
| `sends_to_a_thread_and_waits_for_its_reply` | — | Not ported again: covered by `src-tauri/tests/state.rs` (`threads_run_persist_and_answer_tools`, the thread tools over the socket). |
| `a_busy_thread_queues_and_steer_on_idle_is_refused` | `thread-tools.e2e.ts` › a steer to an idle thread is refused, and a busy thread queues |  |
| `sends_are_refused_where_they_should_be` | `thread-tools.e2e.ts` › sends are refused from a thread at rest, to itself, to nowhere, across projects and up in mode |  |
| `a_wait_ends_when_its_thread_goes_away_or_times_out` | `thread-tools.e2e.ts` › a wait on a busy thread times out<br>`thread-tools.e2e.ts` › the interface has no way to remove a thread while it's waited on *(todo)* | Partial: timing out is ported, going away is a todo. |
| `interrupt_stops_the_turn` | `thread-tools.e2e.ts` › interrupting a thread stops its turn and holds back what was queued |  |
| `launches_a_thread_in_the_sidebar` | `thread-tools.e2e.ts` › a launched thread shows in the sidebar, sent its first message by the caller |  |
| `an_agent_adds_a_project` | `thread-tools.e2e.ts` › an agent adds a project to the rail without leaving the one that shows |  |
| `creates_several_threads_at_once` | `thread-tools.e2e.ts` › several threads are created at once |  |
| `a_launched_thread_on_another_agent_starts_on_its_picks` | `thread-tools.e2e.ts` › needs a caller in Claude's acceptEdits mode, which the stand-in agent doesn't offer (the mapping is in crates/core/src/rank.rs's tests) *(todo)* |  |
| `launch_with_brief_context_carries_the_callers_digest` | `thread-tools.e2e.ts` › a launch with brief context carries the caller's digest to the agent, not to the person | Partial: the stand-in agent echoes only 600 characters. |
| `picks_for_created_threads_are_not_saved_to_codex` | `thread-tools.e2e.ts` › needs a caller in Claude's bypassPermissions mode, which the stand-in agent doesn't offer *(todo)* |  |
| `delegating_starts_a_hidden_child` | `thread-tools.e2e.ts` › delegating starts a hidden child, told its role and who asked |  |
| `a_long_task_title_is_cut_to_72_characters` | `thread-tools.e2e.ts` › a long task's title is cut to 72 characters |  |
| `task_status_reads_and_marks_the_result_delivered` | `thread-tools.e2e.ts` › task_status reads the result and marks it delivered |  |
| `cancel_stops_the_child_and_drops_the_wake` | `thread-tools.e2e.ts` › cancelling stops the child and drops the wake, unless the child now allows more | Partial: clearing queued messages isn't checked. |
| `wait_mode_returns_the_result_or_falls_back_to_waking` | `thread-tools.e2e.ts` › a waited hand-off returns the result, or the child's request, or falls back to waking |  |
| `a_finished_child_wakes_an_idle_parent` | `handoffs.e2e.ts` › a finished child wakes its idle parent, and typing in the child's tab sends to the child |  |
| `a_busy_parent_gets_the_result_after_its_turn` | `thread-tools.e2e.ts` › a busy parent that can't be steered gets its children's results after its turn, as one message |  |
| `children_finishing_together_arrive_as_one_message` | `thread-tools.e2e.ts` › a busy parent that can't be steered gets its children's results after its turn, as one message |  |
| `results_over_16kb_point_to_task_status` | `thread-tools.e2e.ts` › the stand-in agent has no reply that long to hand back *(todo)* |  |
| `a_failed_or_stopped_child_says_so` | `thread-tools.e2e.ts` › a failed or stopped child says so |  |
| `an_unloaded_parent_is_woken` | `handoffs.e2e.ts` › a hand-off cut off by quitting comes back stopped, and its parent, put away, is woken once |  |
| `owed_results_survive_a_restart` | `handoffs.e2e.ts` › a hand-off cut off by quitting comes back stopped, and its parent, put away, is woken once | Partial: one stopped task, no finished-and-owed one beside it. |
| `a_message_from_another_thread_shows_who_sent_it_and_opens_it` | `handoffs.e2e.ts` › a message from another thread says who sent it, and opens that thread |  |
| `a_canvas_link_opens_its_board` | `browser.e2e.ts` › a canvas link in the transcript opens its board in a tab |  |
| `a_child_card_opens_the_child_beside_the_parent` | `handoffs.e2e.ts` › a child's card opens the child in a tab beside the parent; with ⌘, in the chat |  |
| `typing_in_a_child_tab_sends_to_the_child` | `handoffs.e2e.ts` › a finished child wakes its idle parent, and typing in the child's tab sends to the child |  |
| `a_childs_approval_shows_above_the_parents_composer` | `handoffs.e2e.ts` › a child's approval shows above the parent's composer, and a question opens the child |  |
| `a_parent_row_says_how_many_children_run` | `handoffs.e2e.ts` › the parent's row says how many children run |  |
| `a_thread_without_a_session_is_ranked_by_the_mode_it_reopens_in` | `thread-tools.e2e.ts` › needs threads with saved picks and no session; the ranking is in crates/core/src/rank.rs's tests *(todo)* |  |
| `a_child_whose_agent_lacks_its_mode_never_runs` | `thread-tools.e2e.ts` › needs a caller in acceptEdits; the refusal is crates/core/src/agent.rs::a_mode_the_agent_lacks_stops_the_session_before_it_runs *(todo)* |  |
| `a_permission_answered_in_the_child_tab_answers_the_child` | `handoffs.e2e.ts` › a permission answered in the child's tab answers the child, not the parent |  |
| `a_question_answered_in_the_child_tab_answers_the_child` | `handoffs.e2e.ts` › a question answered in the child's tab answers the child |  |
| `launching_needs_a_first_message` | `thread-tools.e2e.ts` › launching needs a first message, and leaves no blank thread behind |  |
| `interrupting_with_stop_pauses_the_threads_children` | `thread-tools.e2e.ts` › another thread's interrupt with stop pauses the thread's hand-offs |  |
| `stopping_the_parent_pauses_its_children_until_it_hears_from_the_person` | `handoffs.e2e.ts` › stopping the parent pauses its children until it hears from the person |  |
| `a_queued_wake_is_sent_after_a_restart` | `thread-tools.e2e.ts` › a wake is only left queued by state the interface can't reach (queued messages surviving is crates/core/src/store.rs::links_and_queued_messages_survive_a_save_and_load) *(todo)* |  |
| `stop_pauses_grandchildren_below_a_child_that_ended_its_turn` | `thread-tools.e2e.ts` › stop reaches a grandchild below a child that ended its turn |  |
| `a_stopped_or_paused_thread_is_not_woken_by_an_owed_result` | `thread-tools.e2e.ts` › a thread the person just stopped isn't woken by a result it's owed | Partial: the paused-child half isn't covered. |
| `a_message_from_another_thread_resumes_paused_hand_offs` | `thread-tools.e2e.ts` › a message from another thread resumes the hand-offs a stop paused |  |
| `lays_out_readme_images_like_github` | `editor.e2e.ts` › a README's pictures are laid out as GitHub lays them out |  |
| `draws_markdown_and_svg_beside_their_source` | `editor.e2e.ts` › Markdown and SVG show as source, drawn, or both side by side | Partial: mermaid's exact shape isn't compared. |
| `pulses_only_while_the_window_is_in_front` | `chat.e2e.ts` › a thread's mark turns only while its agent works | Rewritten: marks are CSS animations here, so the test checks nothing turns unless an agent works. |
| `commit_button_breathes_while_writing` | `git.e2e.ts` › the write button pulses while the agent writes the message, then stops | Checks the CSS animation runs and ends, in place of the old frame count. |
| `workspace_tabs_live_in_the_title` | `popouts.e2e.ts` › they sit in the title, stay put as the side panel changes, and scroll when there are many<br>`popouts.e2e.ts` › the showing tab stays in view when the side panel narrows the strip *(known bug)* | Partial: no window resize; scrolled by `scrollLeft`. |
| `the_launcher_scrolls` | `launcher.e2e.ts` › the launcher's list scrolls when it holds more than fits | Scrolled by `scrollTop` (a made-up wheel event doesn't scroll). |
| `a_failed_turn_is_tried_again` | `chat.e2e.ts` › a failed turn is tried again, by its button or by Enter |  |

Also new: `browser.e2e.ts` › opens blank, loads a file of the project by its path, and closes with its tab.

## Bugs these tests found

Each is held by a `test.fails`, a skip or a todo named above.

1. `src/chat/transcript.tsx:166`: a thread left scrolled back comes back at its end. The place is noted on unmount, when the scroller is already gone, and the transcript isn't made anew per thread.
2. `src/chat/find.tsx:91`: Find in a long thread. A match in a row never drawn is scrolled towards but not lit (the six tries run out first), and a step to a far match can stop short of its row.
3. `src/launcher/launcher.tsx`: closing the launcher with Escape leaves the keys on nothing, not on the composer that had them.
4. `src/chat/comments.tsx`: the comment box is focused while still hidden for measuring, which WebKit ignores, so typing goes elsewhere until it's clicked.
5. `src/composer/composer.tsx` (`replaceChip`): swapping a chip moves the caret after it, and a chip taken out leaves its space.
6. `src/app/rail.tsx:202`: a project's menu asks for icon suggestions after its rows are built, so "Looking for pictures…" never changes until the menu is reopened.
7. `src/app/files-page.tsx:50`: opening the first file remounts the tree (the split layout), so the row just clicked is no longer picked and ⌘ ⌫ does nothing.
8. `src/editor/code-editor.tsx:285`: ⌘ L with lines picked in the gutter and no text selected is swallowed by the editor; no comment box.
9. `src/app/file-tab.tsx:209`: going to a definition or symbol in a file that isn't open yet opens it with the caret on line 1.
10. `src/app/navigation.ts:14`: Go Back after a ⌘-click from a Git diff doesn't return to the diff.
11. `src/git/shell.tsx:29`: a pull that stops on a conflict toggles the Changes page shut when it was already open.
12. `src/prefs/preferences.tsx:235`: unfolding Settings from the search icon doesn't focus the search box.
13. `src-tauri/src/sessions.rs:123`: New Thread in the main window takes a detached window's blank thread.
14. `src/app/detached.tsx` (`onDrop`): a file open in a main-window tab and dropped on a detached window ends up open in both.
15. `src/app/tab-strip.tsx`: the showing tab isn't kept in view when the side panel narrows the strip.
16. `src-tauri/src/popouts.rs:191`: Move to Main Window raises the window even under `CHAT_NO_FOCUS` (from reading; its test is skipped for that).

Fixed along the way: the working list stayed open after a thread was picked from it (`src/app/rail-status.tsx`).
