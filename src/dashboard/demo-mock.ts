// A made-up backend for the #prefs, #dashboard, #usage and #missions demos
// in a plain browser: settings, fonts, a year of usage, limits and a mailbox.
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { AgentLimits, Settings } from "../ipc";
import type { Mission, MissionsView } from "../missions/pin";
import type { Day, Range, Stats, Week } from "./types";

/** A repeatable sequence, so screenshots hold still. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const DAY = 86_400_000;

export const settings: Settings = {
  projects: [],
  agents: [],
  agent: 0,
  ui_font: null,
  mono_font: null,
  ui_font_size: null,
  mono_font_size: null,
  ui_font_weight: null,
  mono_font_weight: null,
  editor_font: null,
  editor_font_size: null,
  terminal_font: null,
  terminal_font_size: null,
  follow_up_mode: "steer",
  activity: "summary",
  scrubber: null,
  thread_sort: "last_active",
  notifications: null,
  tab_width: null,
  indent_guides: null,
  word_wrap: false,
  save_mode: "focus_change",
  save_delay_ms: null,
  commit_box_height: null,
  missions: null,
  confetti: "button",
  image_diff_stacked: false,
};

function stats(range: Range, now: Date): Stats {
  const r = rng(7);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(today.getTime() + (6 - today.getDay()) * DAY);
  const start = new Date(end.getTime() - (53 * 7 - 1) * DAY);
  const projects = ["/Users/me/code/chat", "/Users/me/code/make", "/Users/me/code/blog", "", "/Users/me/code/notes"];
  const heat: Day[] = [];
  for (let t = start.getTime(), i = 0; i < 53 * 7; i++, t += DAY) {
    const d = new Date(t);
    const future = d > today;
    const active = !future && r() < 0.62;
    const tokens = active ? Math.round(2e5 + r() ** 2 * 8e6) : 0;
    const turns = active ? 3 + Math.floor(r() * 40) : 0;
    const ps: [string, number, number][] = active ? projects.slice(0, 1 + Math.floor(r() * 4)).map((p, k) => [p, Math.round(tokens / (k + 1.6)), Math.max(1, Math.round(turns / (k + 2)))]) : [];
    heat.push({ date: iso(d), tokens, turns, counted: active, threads: active ? 1 + Math.floor(r() * 6) : 0, future, projects: ps });
  }
  const counts = heat.filter((d) => d.tokens > 0).map((d) => d.tokens).sort((a, b) => a - b);
  const q = (f: number) => counts[Math.floor((counts.length - 1) * f)] ?? 0;
  const steps: [number, number, number] = [q(0.25), q(0.5), q(0.75)];
  const levels = heat.map((d) => (d.turns === 0 ? 0 : d.tokens <= steps[0] ? 1 : d.tokens <= steps[1] ? 2 : d.tokens <= steps[2] ? 3 : 4));
  const month = today.getDate();
  const daysIn = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const lastDays = new Date(today.getFullYear(), today.getMonth(), 0).getDate();
  const running = (n: number, scale: number) => {
    let sum = 0;
    return Array.from({ length: n }, () => (sum += r() * scale));
  };
  const thisMonth = running(month, 14);
  const lastMonth = running(lastDays, 11);
  const projected = (thisMonth[month - 1] / month) * daysIn;
  const weeks: Week[] = Array.from({ length: 12 }, (_, i) => {
    const s = new Date(today.getTime() - (today.getDay() + (11 - i) * 7) * DAY);
    return { start: iso(s), peak: 20 + r() * 80, hits: Math.floor(r() * 3), adds: Math.round(r() * 4000), dels: Math.round(r() * 2200) };
  });
  const hours = Array.from({ length: 24 }, (_, h) => Math.round((h >= 9 && h <= 23 ? 1 : 0.15) * (0.4 + r()) * 3e6 * (h === 15 ? 1.8 : 1)));
  const daily = () => Array.from({ length: 30 }, () => Math.round(r() * 1e6));
  const label = { week: 7, month: 30, quarter: 90, year: 365, all: 400 }[range];
  const last = heat.filter((d) => !d.future).slice(-label);
  const tokens = last.reduce((a, d) => a + d.tokens, 0);
  return {
    range,
    empty: false,
    unit: "tokens",
    tokens_since: null,
    tokens,
    prior_tokens: Math.round(tokens * 0.82),
    cost: thisMonth[month - 1] * (label / 30),
    currency: "USD",
    turns: last.reduce((a, d) => a + d.turns, 0),
    threads: 84,
    projects: 5,
    active_days: last.filter((d) => d.turns > 0).length,
    span_days: label,
    agent_ms: 62 * 3_600_000,
    median_turn_ms: 94_000,
    allowed: 412,
    denied: 17,
    top_project: "chat",
    heat,
    heat_steps: steps,
    heat_turn_steps: [0, 0, 0],
    streak: 6,
    longest_streak: 23,
    hours,
    weekdays: [3e6, 9e6, 11e6, 8e6, 12e6, 7e6, 2e6],
    spend: { this: thisMonth, from: 0, last: [lastMonth, 0], days: daysIn, month: today.toLocaleString("en-US", { month: "long" }), last_month: new Date(today.getFullYear(), today.getMonth() - 1, 1).toLocaleString("en-US", { month: "long" }) },
    projects_top: [
      { name: "chat", path: "/Users/me/code/chat", tokens: 48e6, cost: 212, threads: 41, turns: 900, weight: 48e6, last_active: now.getTime() - 3600_000, daily: daily() },
      { name: "make", path: "/Users/me/code/make", tokens: 21e6, cost: 88, threads: 17, turns: 400, weight: 21e6, last_active: now.getTime() - 2 * DAY, daily: daily() },
      { name: "blog", path: "/Users/me/code/blog", tokens: 7e6, cost: 31, threads: 9, turns: 120, weight: 7e6, last_active: now.getTime() - 6 * DAY, daily: daily() },
      { name: "Chats", path: "", tokens: 3.2e6, cost: 12.4, threads: 12, turns: 60, weight: 3.2e6, last_active: now.getTime() - DAY, daily: daily() },
      { name: "notes", path: "/Users/me/code/notes", tokens: 1.1e6, cost: 4.2, threads: 3, turns: 22, weight: 1.1e6, last_active: now.getTime() - 20 * DAY, daily: daily() },
    ],
    projects_rest: { name: "3 others", path: "", tokens: 0.8e6, cost: 2.1, threads: 4, turns: 12, weight: 0.8e6, last_active: now.getTime() - 30 * DAY, daily: daily() },
    models: [
      ["Opus 5.5", 6.1e6],
      ["Sonnet 4.5", 2.2e6],
      ["Haiku 5.5", 0.6e6],
      ["gpt-6.1-sol", 0.2e6],
    ],
    tools: [
      ["read", 2840, 0],
      ["edit", 1912, 41],
      ["execute", 1205, 88],
      ["search", 880, 0],
      ["fetch", 212, 9],
      ["think", 190, 0],
      ["delete", 44, 12],
      ["move", 20, 0],
    ],
    weeks,
    cache: { input: 9e6, output: 8e6, cache_read: 61e6, cache_write: 7e6 },
    bests: {
      longest: { thread: 1, title: "Port the dashboard to Tauri", project: "chat", at: now.getTime() - 2 * DAY, value: 4.2 * 3_600_000 },
      priciest: { thread: 2, title: "Rebuild the composer", project: "chat", at: now.getTime() - 9 * DAY, value: 38.4 },
      most_files: { thread: 3, title: "Split the widgets crate", project: "make", at: now.getTime() - 15 * DAY, value: 87 },
      biggest_day: heat.filter((d) => !d.future).reduce((a, d) => (d.tokens > a.tokens ? d : a)),
    },
    levels,
    part_of_day: "in the afternoon",
    late_share: 0.18,
    peak_hour: 15,
    projected,
  };
}

const FONTS = ["Arial", "Avenir Next", "Courier New", "Fira Code", "Georgia", "Helvetica Neue", "JetBrains Mono", "Menlo", "Monaco", "SF Mono", "SF Pro", "Times New Roman", "Verdana"];

export function limits(now = Date.now() / 1000): AgentLimits[] {
  const hour = 3600;
  return [
    {
      agent: 0,
      agent_name: "Claude",
      limits: [
        { window: "five_hour", status: "allowed", used: 42, resets_at: Math.floor(now + 2.2 * hour), short_name: "5h", long_name: "5-hour limit" },
        { window: "seven_day", status: "warning", used: 71, resets_at: Math.floor(now + 2.6 * 24 * hour), short_name: "Week", long_name: "Weekly limit" },
      ],
    },
  ];
}

export function install(mission: Mission | null) {
  let current = { ...settings };
  let box: MissionsView = { on: true, active: mission, streak: 3 };
  const push = () => emit("missions", box);
  // The settings window listens for the menu's events on itself.
  mockWindows("settings");
  mockIPC(
    async (cmd, args) => {
      const a = (args ?? {}) as Record<string, unknown>;
      switch (cmd) {
        case "get_settings":
          return current;
        case "update_settings":
          current = { ...current, ...(a.patch as Partial<Settings>) };
          setTimeout(() => emit("settings", current));
          return null;
        case "list_fonts":
          return FONTS;
        case "usage_stats":
          return stats(a.range as Range, new Date());
        case "limits":
          return limits();
        case "thread_place":
          return { project: 1, thread: 1 };
        case "missions_state":
          return box;
        case "mission_accept": {
          const m = box.active;
          if (m?.phase.kind === "offered") {
            const now = Date.now();
            box = { ...box, active: { ...m, phase: { kind: "showing", since: now, until: now + (a.rollMs as number) + 800 * m.pin.length } } };
            push();
            setTimeout(() => {
              box = { ...box, active: { ...box.active!, phase: { kind: "waiting", turns_left: 3 } } };
              push();
            }, (a.rollMs as number) + 800 * m.pin.length);
          }
          return box;
        }
        case "mission_submit": {
          const m = box.active;
          if (m?.phase.kind !== "recall") return null;
          const answer = a.answer as string;
          const right = answer === m.pin;
          const last = m.phase.tries + 1 >= 2;
          box = {
            streak: right ? box.streak + 1 : last ? 0 : box.streak,
            on: true,
            active: { ...m, guess: answer, phase: right || last ? { kind: "done", solved: right } : { kind: "recall", tries: m.phase.tries + 1 } },
          };
          push();
          return right;
        }
        case "mission_put_away":
          if (box.active?.phase.kind === "done") {
            box = { ...box, active: null };
            push();
          }
          return null;
        default:
          return null;
      }
    },
    { shouldMockEvents: true },
  );
}
