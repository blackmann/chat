// The settings window, and what the main window takes from it.
import { invoke } from "@tauri-apps/api/core";

export { Preferences } from "./preferences";
export { applyFonts, installedFonts, DEFAULT_MONO, UI_SIZE, MONO_SIZE } from "./fonts";

/** Open the settings window, or bring it forward (⌘ ,). */
export const openPreferences = () => invoke<void>("open_preferences").catch((e) => console.error("settings", e));
