// Every setting the window lists (preferences.rs's pref_rows): where it
// lives, what it's called and does, and its control.
import type { ReactNode } from "react";
import type { Settings } from "../ipc";
import { keys, type IconName } from "../ui";

export type Section = "Appearance" | "Editor" | "Chat";
export const SECTIONS: { name: Section; icon: IconName }[] = [
  { name: "Appearance", icon: "palette" },
  { name: "Editor", icon: "file" },
  { name: "Chat", icon: "message" },
];

export interface Row {
  section: Section;
  group: string;
  title: string;
  description: string;
  /** What else to find it by. */
  also?: string;
  /** The room its control needs; the description gets the rest. */
  width: number;
  control: ReactNode;
}

export const matches = (r: Row, query: string) => [r.title, r.description, r.also ?? "", r.group, r.section].some((t) => t.toLowerCase().includes(query));

/** A menu's button, one with a size stepper beside it, a switch. */
export const PICKER = 168;
export const STEPPER = 70;
export const FONT = PICKER + 6 + STEPPER;
export const SWITCH = 40;

export const DEFAULT_TAB_WIDTH = 4;
export const DEFAULT_SAVE_DELAY = 1000;
export const TAB_WIDTHS: [number, string][] = [
  [2, "2"],
  [4, "4"],
  [8, "8"],
];
export const SAVE_DELAYS: [number, string][] = [
  [500, "0.5 s"],
  [1000, "1 s"],
  [3000, "3 s"],
];
export const saveModes = (): [Settings["save_mode"], string][] => [
  ["focus_change", "On focus change"],
  ["after_delay", "After a delay"],
  ["manual", `Only ${keys("secondary-s")}`],
];
export const CONFETTI: [Settings["confetti"], string][] = [
  ["button", "From the button"],
  ["window", "Full window"],
  ["off", "Off"],
];
export const FOLLOW_UP: [Settings["follow_up_mode"], string][] = [
  ["queue", "Queue"],
  ["steer", "Steer"],
];
export const ACTIVITY: [Settings["activity"], string][] = [
  ["summary", "Summary"],
  ["visible", "Visible"],
  ["hidden", "Hidden"],
];

/** The copy for each row, in the order the pages list them. */
export const COPY = {
  ui: ["Appearance", "Fonts", "Interface font", "The transcript, menus, tabs and panels.", "Interface font size"],
  uiWeight: ["Appearance", "Fonts", "Interface font weight", "Headings and labels stay a step heavier.", ""],
  mono: ["Appearance", "Fonts", "Code font", "Code blocks in replies, and paths.", "Code font size"],
  weight: ["Appearance", "Fonts", "Code font weight", "Families without it use their nearest one.", ""],
  terminal: ["Appearance", "Terminal", "Terminal font", "Follows the code font until you pick one.", "Terminal font size"],
  editor: ["Editor", "Font", "Editor font", "Open files and diffs. Follows the code font.", "Editor font size"],
  tabWidth: ["Editor", "Code", "Tab width", "Columns a tab spans in files, diffs and code blocks.", ""],
  guides: ["Editor", "Code", "Indent guides", "Faint vertical lines at each indent level.", ""],
  saveMode: ["Editor", "Editing", "Save edits", `When a file you’re editing is written to disk. ${keys("secondary-s")} saves at any time.`, ""],
  saveDelay: ["Editor", "Editing", "Save delay", "How long typing pauses before the file is saved.", ""],
  confetti: ["Editor", "Git", "Confetti on push", "A little celebration when a push or sync lands.", ""],
  followUp: ["Chat", "Messages", "While the agent is working", "Queue waits for the current turn to finish. Steer sends to the running turn when the agent supports it.", ""],
  activity: ["Chat", "Messages", "Thinking and tool calls", "Summary shows them during a turn, then folds them into one line. Edits stay listed either way.", ""],
  scrubber: ["Chat", "Messages", "Message scrubber", "Marks down the left of a thread, one for each message you sent. Rest on one to preview it; click or drag to go there.", ""],
  notify: [
    "Chat",
    "Notifications",
    "Notify when a thread needs you",
    "When a turn finishes or the agent asks a question while you’re looking elsewhere. Click one to open the thread.",
    "",
  ],
  missions: ["Chat", "Missions", "Missions", "Tiny memory games that arrive in the rail’s mail icon now and then while agents work.", ""],
} satisfies Record<string, [Section, string, string, string, string]>;

export const row = (copy: [Section, string, string, string, string], width: number, control: ReactNode): Row => {
  const [section, group, title, description, also] = copy;
  return { section, group, title, description, also, width, control };
};
