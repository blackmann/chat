// The ⌘ K launcher.
//
//   <Launcher open onClose prefix openKey tabs threads commands projects
//             onTab onThread onProject roots file relative />
//   launcher (⌘ K) → toggle open; go_to_symbol (⌘ T) → open with prefix "#";
//   go_to_symbol_in_file (⌘ R) → open with prefix "@" (bump openKey when already open).
//   `commands` are the registry's ({ id, title, keys, run }): those the old
//   panel listed are named and ordered as it did; the rest follow.
import "./launcher.css";

export { Launcher, launcherCommands, type LauncherProps, type LauncherCommand, type LauncherTab, type LauncherThread, type LauncherProject } from "./launcher";
export { mode, score, items, rankSymbols, kindName, kindLook, symbolDetail, normalize, LAUNCHER_COMMANDS, SHOWN, RECENT_THREADS, type Mode, type Item, type Section, type Sources } from "./rank";
