//! Chat's Tauri backend: owns the store, settings, agents, git, language
//! servers, terminals and browser pages, and talks to the interface (React, in
//! `src/`) through commands and events.
pub mod browser;
pub mod browser_agent;
pub mod browser_serve;
pub mod chat_extra;
pub mod commands;
pub mod compose;
pub mod debug;
pub mod dev_servers;
pub mod drag_out;
pub mod emit;
pub mod files;
pub mod fonts;
pub mod git;
pub mod layers;
pub mod lsp;
pub mod media;
pub mod mentions;
pub mod menu;
pub mod missions;
pub mod popouts;
pub mod project_search;
pub mod prefs_window;
pub mod projects;
pub mod remote;
pub mod saving;
pub mod search;
pub mod self_update;
pub mod sessions;
pub mod startup;
pub mod stats;
pub mod state;
pub mod tasks;
pub mod terminal;
pub mod threads;
pub mod tools;
pub mod view;
pub mod window;
pub mod window_place;

use state::{App, Options};
use std::sync::Arc;
use tauri::{Manager, RunEvent, WindowEvent};

/// Paths opened before the state was up, taken when it is.
static EARLY_OPENS: std::sync::Mutex<Vec<std::path::PathBuf>> = std::sync::Mutex::new(Vec::new());

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    startup::prepare();
    // Before any webview: the interface lets clicks through to pages under it.
    layers::init();
    #[cfg(target_os = "macos")]
    if window::quiet() {
        layers::mac::never_activate();
    }
    let builder = tauri::Builder::default();
    // Launched while someone works in another app, dev runs can stay behind it.
    #[cfg(target_os = "macos")]
    let builder = builder.activate_ignoring_other_apps(!window::quiet());
    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Local files for the browser tab's pages: chat://files/<path>.
        .register_asynchronous_uri_scheme_protocol(browser_serve::SCHEME, browser::serve_scheme)
        .setup(|app| {
            let handle = app.handle().clone();
            let rt = tauri::async_runtime::handle().inner().clone();
            let state = App::new(Arc::new(emit::Tauri(handle.clone())), rt, Options { listen: true, notify: true });
            app.manage(state.clone());
            app.manage(git::Git::new(Arc::new(emit::Tauri(handle.clone())), tauri::async_runtime::handle().inner()));
            terminal::manage(app);
            app.manage(lsp::Lsp::new(Arc::new(emit::Tauri(handle.clone())), tauri::async_runtime::handle().inner().clone(), {
                // Read as servers start: the user's entries and every project's folders.
                let state = state.clone();
                Arc::new(move || state.with(|c| (c.settings.language_servers.clone(), c.projects.iter().flat_map(|p| p.roots()).collect())))
            }));
            app.manage(project_search::ProjectSearch::new(Arc::new(emit::Tauri(handle.clone())), tauri::async_runtime::handle().inner().clone()));
            // Paired phones, on the same state the windows show; a phone asking to pair brings the window forward.
            let remote = remote::Remote::new(state.clone(), Arc::new(emit::Tauri(handle.clone())), {
                let handle = handle.clone();
                Box::new(move || window::raise(&handle, state::MAIN))
            });
            remote.init();
            app.manage(remote);
            app.manage(self_update::SelfUpdate::new(state.clone(), Arc::new(emit::Tauri(handle.clone()))));
            app.manage(popouts::Popouts::default());
            // The menu bar is the Mac's; elsewhere it would sit in every window.
            #[cfg(target_os = "macos")]
            {
                let wrap = state.with(|c| c.settings.word_wrap);
                app.set_menu(menu::build(&handle, wrap)?)?;
            }
            browser::init(&handle, &state);
            window::open_main(&handle)?;
            debug::serve(&handle);
            listen_for_notification_clicks(&handle, &state);
            let early = std::mem::take(&mut *EARLY_OPENS.lock().unwrap_or_else(|e| e.into_inner()));
            if !early.is_empty() {
                startup::open_paths(&state, early);
            }
            Ok(())
        })
        .on_menu_event(menu::on_event)
        .on_window_event(|window, event| {
            let Some(app) = window.try_state::<App>() else { return };
            match event {
                WindowEvent::Focused(focused) => {
                    app.with(|c| c.set_window_active(window.label(), *focused));
                    // Coming forward, the Changes page looks again, in case an event was missed.
                    if *focused && let Some(git) = window.try_state::<git::Git>() {
                        git.refresh();
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => window_place::moved(window),
                WindowEvent::CloseRequested { .. } => window_place::keep(window),
                WindowEvent::Destroyed => {
                    app.with(|c| c.forget_window(window.label()));
                    layers::forget(&window::ui_label(window.label()));
                    if let Some(b) = browser::get() {
                        b.forget_window(window.label());
                    }
                }
                _ => {}
            }
        })
        .invoke_handler({
        let commands: Box<dyn Fn(tauri::ipc::Invoke) -> bool + Send + Sync> = Box::new(tauri::generate_handler![
            lsp::lsp_servers,
            lsp::lsp_open,
            lsp::lsp_change,
            lsp::lsp_close,
            lsp::lsp_navigable,
            lsp::lsp_line_map,
            lsp::lsp_definition,
            lsp::lsp_references,
            lsp::lsp_hover,
            lsp::lsp_highlights,
            lsp::lsp_workspace_symbols,
            lsp::lsp_document_symbols,
            lsp::lsp_log,
            lsp::lsp_restart,
            lsp::lsp_stop,
            lsp::lsp_update,
            lsp::lsp_restart_all,
            lsp::lsp_stop_all,
            project_search::project_search_start,
            project_search::project_search_cancel,
            project_search::project_search_replace,
            project_search::find_files,
            mentions::mention_index,
            mentions::mention_paths,
            mentions::paste_attachments,
            mentions::store_pasted_image,
            mentions::setting_defaults,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_kill,
            terminal::terminal_busy,
            commands::bootstrap,
            commands::projects,
            commands::threads,
            commands::open_project,
            commands::new_thread,
            commands::show_thread,
            commands::watch_thread,
            commands::unwatch_thread,
            commands::thread_place,
            commands::send_message,
            commands::retry_turn,
            commands::stop_turn,
            commands::answer_permission,
            commands::ask_pick,
            commands::ask_reply,
            commands::set_agent,
            commands::set_setting,
            commands::change_sides,
            commands::search_threads,
            commands::add_project,
            commands::open_folder,
            commands::remove_project,
            commands::move_project,
            commands::rename_project,
            commands::add_folders,
            commands::remove_folder,
            commands::set_project_icon,
            commands::icon_suggestions,
            commands::project_glance,
            commands::instruction_files,
            commands::get_settings,
            commands::update_settings,
            commands::set_project_tabs,
            commands::limits,
            commands::working,
            commands::list_dir,
            commands::read_file,
            commands::write_file,
            commands::create_path,
            commands::move_path,
            commands::rename_path,
            commands::copy_into,
            commands::trash_path,
            commands::reveal_path,
            commands::editors,
            commands::open_with,
            commands::watch_file,
            commands::unwatch_file,
            commands::open_window,
            window::open_detached_window,
            popouts::popout_show,
            popouts::popout_tabs,
            popouts::popout_attach,
            popouts::popout_release,
            popouts::fresh_thread,
            popouts::popouts_held,
            popouts::popout_open,
            popouts::quit_app,
            prefs_window::open_preferences,
            prefs_window::edit_settings_file,
            fonts::list_fonts,
            stats::usage_stats,
            missions::missions_state,
            missions::mission_accept,
            missions::mission_submit,
            missions::mission_put_away,
            layers::layers_set,
            browser::page_create,
            browser::page_state,
            browser::page_place,
            browser::page_navigate,
            browser::page_action,
            browser::page_annotate,
            browser::page_set_viewport,
            browser::page_clear_notes,
            browser::page_close,
            browser::page_forget_window,
            browser::page_presets,
            browser::browser_theme,
            browser::browser_start,
            browser::browser_canvases,
            browser::thread_servers,
            browser::dev_server_stop,
            browser::canvas_target,
            chat_extra::resolve_link,
            chat_extra::paths_are_files,
            chat_extra::diff_target,
            git::git_watch,
            git::git_unwatch,
            git::git_refresh,
            git::git_operate,
            git::git_init,
            git::git_fetch_quietly,
            git::git_write_message,
            git::git_writing,
            git::git_diff,
            git::git_resolve_conflict,
            git::git_log,
            git::git_commit_detail,
            git::git_commit_diff,
            git::git_remote_link,
            git::git_pull_request,
            git::git_file_info,
            git::git_blame_text,
            drag_out::drag_out,
            media::media_still,
            media::open_in_default_app,
            remote::remote_view,
            remote::remote_set_enabled,
            remote::remote_pair,
            remote::remote_cancel_pairing,
            remote::remote_answer_pairing,
            remote::remote_remove_device,
            self_update::update_view,
            self_update::update_check,
            self_update::update_install,
            self_update::update_relaunch,
        ]);
        // Pages reach Tauri's IPC too (and chat:// counts as the app's origin): none of the app's commands are theirs.
        move |invoke: tauri::ipc::Invoke| {
            if browser::is_page(invoke.message.webview_ref().label()) {
                invoke.resolver.reject("Not for pages.");
                return true;
            }
            commands(invoke)
        }
        })
        .build(tauri::generate_context!())
        .expect("the app to build");
    // Before it runs, so there's never a Dock icon, nor a way to come forward.
    #[cfg(target_os = "macos")]
    let app = {
        let mut app = app;
        if window::headless() {
            app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
            layers::mac::stay_awake();
        }
        app
    };
    app.run(|handle, event| match event {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            RunEvent::Opened { urls } => {
                let paths: Vec<_> = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
                match handle.try_state::<App>() {
                    Some(app) => {
                        startup::open_paths(&app, paths);
                        window::raise(handle, state::MAIN);
                    }
                    None => EARLY_OPENS.lock().unwrap_or_else(|e| e.into_inner()).extend(paths),
                }
            }
            RunEvent::Exit => {
                if let Some(main) = handle.get_window(state::MAIN) {
                    window_place::keep(&main);
                }
                terminal::kill_all(handle);
                if let Some(lsp) = handle.try_state::<lsp::Lsp>() {
                    lsp.shutdown();
                }
                if let Some(app) = handle.try_state::<App>() {
                    startup::quit(&app);
                }
            }
            _ => {}
        });
}

/// Bring up the thread whose notification was clicked: the window comes
/// forward, and the interface is told which thread to show.
fn listen_for_notification_clicks(handle: &tauri::AppHandle, app: &App) {
    let Some(mut clicks) = chat_core::notify::init() else { return };
    let (handle, weak) = (handle.clone(), app.downgrade());
    tauri::async_runtime::spawn(async move {
        use futures::StreamExt;
        while let Some(id) = clicks.next().await {
            let Some(app) = App::upgrade(&weak) else { break };
            let place = app.with(|c| c.thread_at(id).map(|(p, _)| c.projects[p].id));
            let Some(project) = place else { continue };
            window::raise(&handle, state::MAIN);
            use tauri::Emitter;
            let _ = handle.emit_to(state::MAIN, emit::NOTIFY_CLICKED, serde_json::json!({ "project": project, "thread": id }));
        }
    });
}
