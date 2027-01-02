# Contracts between the shell and the views

(Other sections are appended by their owners.)

## Language servers, project search, Go to File, ⌘ K (src/lsp, src/search, src/launcher)

Backend: `src-tauri/src/lsp.rs` (managed `Lsp`, events `lsp_servers`, `lsp_log:{key}`) and
`src-tauri/src/project_search.rs` (managed `ProjectSearch`, event `project_search:{project}`).
Positions cross the bridge as 0-based line + UTF-16 character, as `CodeEditor` counts.

File tab (file-tab.tsx):
- `const lsp = useLsp(path, text)` (from `../lsp`) → spread onto `<CodeEditor {...lsp} …/>`;
  pass `path = null` when the file isn't shown as text. It opens/closes the file on its server
  and sends edits (150 ms debounce).
- Header: `<LspBadge path={path} />` inside `PaneHeader`'s trailing children, before "N lines".
- Mount `<LspFloating relative={(p) => relativeToProject(p)} />` once in the shell (notices
  by the pointer and the definitions/references list).

Navigation (F12 jumps, references, ⌘ K symbols):
- Once: `setNavigationHost({ here: () => ({ path, line } | null), show: (spot) => open the
  file tab at spot.line (+ spot.character) })`. `here()` returns the active file tab and its
  cursor line, or null for other tabs.
- `go_back` / `go_forward` commands: `goBack()` / `goForward()` (they return false when their
  stack is empty, so the shell can fall back to its own Place history).
- `go_to_definition` / `find_references`: the editor handles F12/⇧F12 itself through the
  props; elsewhere `look("definition" | "references", path, pos)`.

Rail: `<ServersButton onViewLogs={(name, root) => ws.openTab({ kind: "server_log", name, root })} />`
(renders nothing until a server has started). `server_log` tab body: `<ServerLogView name root />`.

Search tab (`search`): body `<ProjectSearchView project roots isDirty onOpen onReplaced />`.
- `search_project` (⌘ ⇧ F): `openProjectSearch(project, oneLineSelectionOrNull)` then
  `openTab({ kind: "search" })`. Label: `searchTabName(project)` → ["Search", query].
- `onOpen(path, line, first)`: open the file at `line`; when `first` is set select
  `matchRange(editorText, line, first)`.
- `isDirty(path)`: whether an open editor has unsaved edits (Replace All skips those).
- `onReplaced(written)`: editors reload from disk (they also get `file_changed`).
- ⌥⌘C/W/X/R/F, ↑/↓, ↵ and ⌘↵ are handled inside the view.

Go to File (`find_in_files`, ⌘ ⇧ O): show the Files page with
`<FindFile roots onOpen={(p) => openTab({ kind: "file", path: p })} onClose focusKey />` atop it
(bump `focusKey` to refocus/select).

Launcher: `<Launcher open onClose prefix openKey tabs threads commands projects onTab onThread
onProject roots file relative />`. `launcher` (⌘ K) toggles; `go_to_symbol` (⌘ T) opens with
prefix `#`, `go_to_symbol_in_file` (⌘ R) with `@` (bump `openKey` if already open).
`commands` = the registry's `{ id, title, keys, run }` (wrap `run` as `() => run(id)`); ids the
old panel listed get its names, icons and order. `tabs` exclude the active one and the chat;
`threads` exclude blank ones and the one showing; `projects` exclude the current one.

## Git (src/git)

Backend: `src-tauri/src/git.rs` (managed `Git`). A view watches a checkout with `git_watch(folder)`
(counted; `git_unwatch` when done) and hears `git:{key}` (key = first 8 bytes of sha256 of the
folder, hex) whenever what `git status` says changes; the window coming forward rescans. Failures
come back as `GitFailure { what, output, summary, conflicts }` for toasts and the output tab.

Shell mounts (all from `src/git/index.ts`):
- Side panel: `<ChangesPage folders projectId />`; while Changes shows, put `<RepoPicker folders />`
  at the end of the heading (it renders nothing with one folder and no submodules).
- Tabs: `<GitTabView kind />` for `git_diff`, `commits`, `commit_diff`, `git_output`. A
  `commits` kind may carry `sha?` (the commit to select); links also set it through
  `commitToShow`, so the shell's `{ kind: "commits", root }` is enough.
- `git_diff` follows its file when it's staged or unstaged whole: `<FollowStaging />`, mounted
  per diff tab (showing or not), turns it to the other side in place, or closes it when that side
  has a tab already.
- The views open tabs with `ws.openTab` and files as `{ kind: "file", path }`; a stop on
  conflicts calls `showSide("changes")`; "Ask agent to resolve" types into the current thread's
  composer through `composerBus`.
- `src/git/store.ts` exports `useReads(folders)` (what `current.ts`'s `useGit` reads) and
  `useSnapshotFor(path)`.
- Dev: `#git` renders the views beside their tab (mocked in a plain browser; `?folder=` on the
  real backend; `?theme=dark`, `?tab=commits|commit|conflict|image|output`).

## Remote devices and self-update (src/remote, src/update)

Backend: `src-tauri/src/remote.rs` (managed `Remote`, the phone protocol over `chat_core::remote`,
acting on the same `App` the windows use) and `src-tauri/src/self_update.rs` (managed `SelfUpdate`).

Shell mounts, in the rail foot's pill (each is a `button.rail-button` taking `cap`, the pill
position as `data-cap`: `"top" | "middle" | "bottom" | "only"`):
- `<InstallButton cap="top" />` from `src/update` first: it renders nothing unless a project is
  Chat's own repository (`origin` github.com[:/]blackmann/chat with scripts/install-app.sh, macOS
  only). Subscribe to `useUpdate()` if the pill needs to know (`repo != null`) to pick caps.
- `<RemoteButton cap={hasInstall ? "middle" : "top"} />` from `src/remote`, then Settings.
  It opens its own popover (side right) and opens itself when a phone asks to pair (the backend
  also raises the main window). Badge = connected devices; lit while open or connected.
- Both set `data-lit` when lit and carry a `.rail-count` badge; style `.rail-button[data-lit]` if the
  shell wants a shared look (their own CSS only tints the glyph).

Unsaved edits before a restart: whatever holds editable buffers (file tabs) should call
`registerEditsSaver(async () => boolean)` from `src/update` (unregister on unmount). On
`update_restart` the install button runs every saver; `false` from any (a conflict, a failed
write) keeps this build running and toasts "Save or close your unsaved files…".

Events: `remote` (RemoteView), `update` (UpdateView), `update_restart` (null). Commands:
`remote_view`, `remote_set_enabled(on)`, `remote_pair`, `remote_cancel_pairing(all)`,
`remote_answer_pairing(accept)`, `remote_remove_device(id)`, `update_view`, `update_check`,
`update_install` → `"restarting" | "waiting" | "busy" | "nothing"` (rejects with the script's last
6 lines), `update_relaunch`.

## The app shell (src/app)

Windows: each is a plain Tauri window with the interface as a transparent child webview on top
(`ui` in `main`, `ui-<label>` elsewhere; src-tauri/src/window.rs). Kinds come in the URL:
`?window=main` or `?window=detached&file=<path>` / `&thread=<id>&project=<id>`. Backend events
for one window (`menu`, `notify_clicked`) go to the *window's* label: listen with `onWindow`
(src/ipc, which uses `getCurrentWindow()`), not the webview's.

Layers: anything drawn over a page webview (browser tab) must be a cover — the design system's
overlays already call `useCover`. A page's area is an element with `data-hole`; src/app/layers.ts
reports holes and covers to `layers_set`.

What the shell mounts, and with what:
- Chat tab: `<ChatView threadId active actions={chatActions} />` (kept mounted, hidden, while other
  tabs show). `chatActions` (actions.ts) routes openFile/openDiff/openSubagent/openThread/openChild/
  reviewChanges/openCanvas/threadTitle to the shell, and `diffMenu(thread, path, { file, repo })`
  is the diff row's menu. In a window of its own the same asks go to the main window
  (`popout_open` → actions.ts's `perform`), which comes forward.
- `subagent` tab: `<SubagentView threadId toolId actions />`; `thread` tab: `<ThreadPane row actions />`.
- Thread search hits: `goToThread(project, thread)` then `revealParagraph(thread, block, nth, query)`.
- git tab kinds: `<GitTabView kind active />`; side panel: `<ChangesPage folders projectId />`, and
  `<RepoPicker folders />` in its heading while Changes shows.
- `file` tab: file-tab.tsx hosts `CodeEditor` (+ `useLsp`, `LspBadge`); `diff` tab: `DiffView` with
  `change_sides`; `server_log`: `ServerLogView`; `search`: `ProjectSearchView`; `terminal`:
  `TerminalView` (id `${project}:${cwd}`, disposed on close). `browser`: `BrowserTab`.

What the shell offers (import from `src/app/shell.ts`; stable names):
- `openTab(kind, { show?, pinned?, jump? })` → tab id. Kinds: tabs.ts `TabKind` (chat, file, diff,
  git_diff, terminal, server_log, git_output {root}, browser, commits {root, sha?}, commit_diff,
  subagent, thread, search). Opening an open tab shows it; a changed kind (commits' `sha`) is
  updated in place. `replaceTab(id, kind)` (workspace.ts) swaps what a tab holds in place.
  A file a window of its own holds comes forward there instead (null is returned); `here: true`
  opens it in this window regardless.
- Windows of their own: popouts.ts (`popOut`, `popOutTab`, `newThreadWindow`, `takeFiles`) on the
  main window's side, detached.tsx inside them, popouts.rs keeping who holds what (`popouts` tells
  the main window; `popout_add` / `popout_take` / `popout_attach` move tabs between windows).
- `openFile(path, lines?)` (1-based, inclusive lines; `jump` so Back returns), `openDiff`,
  `openSubagent`, `openHandoff`, `revealInFile(path, lines)`, `unsaved(path)`.
- `goToThread(project, thread)`, `selectThread`, `selectProject`, `newThread`, `showSide`,
  `focusComposer(thread?)` (through src/chat/bus.ts), `popOutFile`, `popOutThread`.
- Commands: registry in commands.ts (`{ id, title, keys, menu?, run }`); `provide(id, handler)`
  gives a command a view's meaning while mounted (last wins; return false to let the key through).
  File tabs provide `save:<tabId>`. Keys are matched by physical key. On the Mac a combo the menu
  bar also binds reaches only the menu: the interface is a child webview, which wry keeps out of
  key equivalents (`WryWebView::performKeyEquivalent` says no), so the page never hears it and
  the `menu` event runs the command. `runFrom("key" | "menu", id)` drops a second run from the
  other side within 250 ms all the same. ⌘ V may likewise arrive only as a `paste` (keys.ts hands
  one with nothing focused to the composer). Dev: the debug socket takes `!menu <item> [window]`.
- Keys (keys.ts): a key a view already handled (`defaultPrevented`) goes no further. On the chat
  tab with nothing text-taking focused, typing goes to the composer and ⌘V focuses it. Escape:
  closes the dashboard, then clears a DOM selection, then stops a busy agent.
- Finder drops (drops.ts): mark an element `data-drop-zone="<kind>"` and `onDrop(kind, (paths, el) => …,
  (over, el) => …)`. The chat pane is zone `chat` (→ `dropIntoComposer`), the tab strip `tabs`,
  the Files tree `files` (`data-dir`). Drags inside the interface go by the pointer (drag.ts): the
  webview's drag-drop handler takes HTML drags.
- Back/forward: one pair — src/lsp's line-level jumps first, then the shell's places.

## Settings window, dashboard, usage widget, missions (src/prefs, src/dashboard, src/usage, src/missions)

Backend: `prefs_window.rs` (window label `settings` — the capabilities' name — URL `?window=settings`,
routed in main.tsx), `fonts.rs`, `stats.rs`, `missions.rs`. Commands: `open_preferences`,
`edit_settings_file` (emits `open_paths` `[{kind:"file", path}]` to `main` and raises it — the shell's
existing handler opens the tab), `list_fonts`, `usage_stats(range, reload)`, `missions_state`,
`mission_accept(rollMs)`, `mission_submit(answer)`, `mission_put_away`. Event `missions` (MissionsView).
Missions advance in `Core::on_event` (sessions.rs) through `missions::on_turn_end` when a turn ends
Done/Failed.

Shell mounts:
- `preferences` command (⌘ ,): `run: openPreferences` from `src/prefs` (opens or focuses the window).
  The settings window handles `close_tab` (⌘ W), `toggle_threads` (⌘ B) and Esc itself via `onWindow("menu")`.
- Fonts: `applyFonts(settings, root?)` from `src/prefs` sets --ui-font/--ui-size/--ui-weight/--mono-*/--editor-*/
  --terminal-* (same as app.tsx's `useFonts`; swap it in to share the fallback stacks).
- Dashboard: replace app.tsx's placeholder body with `<Dashboard />` from `src/dashboard` inside the
  existing `.dashboard` sheet (it fills it and inherits its radius). "Open thread →" uses
  `threadPlace(row)` + `goToThread` by default (that closes the dashboard); pass `openThread(row)` to override.
- Rail: replace rail-status.tsx's `LimitBattery` with `<LimitBattery agent={thread?.meta.agent} />` from
  `src/usage` (battery + the usage popover, right of it, redrawn every 30 s), and the Missions placeholder
  with `<MissionsButton />` from `src/missions` (renders nothing when `settings.missions === false`;
  card above it; click-away/Esc put it away).
- Confetti: src/git/confetti.ts's `throwConfetti` (the settings window uses it to preview the choice).
- Dev: `#prefs`, `#dashboard`, `#usage`, `#missions` (mocked in a browser or with `?mock`;
  `?theme=dark|light`; `#missions?phase=offered|showing|waiting|recall|missed|solved`).

## The browser tab and canvases (src/browser)

Backend: `src-tauri/src/browser.rs` (pages: one child webview `page-<id>` per browser tab, under the
interface; commands `page_*`, event `page` with a `PageView`), `browser_serve.rs` (`chat://files/<path>`,
per-page allowed folders, the canvas viewer and its `?board`), `browser_agent.rs` (agents' `browser_*` /
`canvas_*` tools), `dev_servers.rs`. Page webviews may call no app command (lib.rs wraps the handler) and
the capability is granted by webview label (`ui`, `ui-*`, `settings`), so pages get no plugin either.

- Tab kind `{ kind: "browser", id }`: `id` is the backend's page id. Open one with `openBrowser(url?)`
  (a blank tab when no url; typed text is normalized: `:3000`, paths, bare domains, searches). Body:
  `<BrowserTab id />` (drawn only while shown; unmounting hides and parks the page).
- Names/marks: `browserTabName(id)` / `browserGlyph(id)`; views that name tabs call `usePages()` to follow titles.
- Canvases: `openCanvas(folderOrPath)` (chat's `openCanvas` action, `chat://canvas/<folder>` links)
  shows the tab already on it or opens one.
- `startBrowser()` once per main window (app.tsx): annotations → chips in the showing thread's composer
  (`composerBus.insertChip`, `.replaceChip` on pin edits, `.submit` for ⌘↵ Send), agents' pages get tabs
  (`ws.openTabIn`), closed tabs close their pages, canvases get the app's palette (`browser_theme`).
- Context page: `<ThreadServers thread project />` (Servers: what the thread's agent started, open/stop)
  and `<Prototypes project />` (the project's canvases), mounted before Files.
- Where the page shows, `.app` is masked away (`data-cut`), so only overlays (covers, outside `.app`)
  draw over it.
