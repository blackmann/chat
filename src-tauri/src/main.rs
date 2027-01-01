// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Agents run this binary again as their MCP server for Chat's own tools,
    // which talks to the running app over a local socket: no window for that.
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(chat_core::worktree_tool::FLAG) {
        chat_core::worktree_tool::serve(&args[2..]);
        return;
    }
    chat_lib::run()
}
