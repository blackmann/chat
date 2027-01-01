// The dashboard's numbers as the backend sends them (chat-core stats.rs,
// with src-tauri/src/stats.rs's extras). Dates are "YYYY-MM-DD", times Unix ms.
export type Range = "week" | "month" | "quarter" | "year" | "all";
export type Unit = "tokens" | "turns";

export interface Tokens {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export interface Day {
  date: string;
  tokens: number;
  turns: number;
  counted: boolean;
  threads: number;
  future: boolean;
  /** (folder, tokens, turns), the busiest first. */
  projects: [string, number, number][];
}

export interface Spend {
  this: number[];
  from: number;
  last: [number[], number] | null;
  days: number;
  month: string;
  last_month: string;
}

export interface ProjectStat {
  name: string;
  path: string;
  tokens: number;
  cost: number;
  threads: number;
  turns: number;
  weight: number;
  last_active: number;
  daily: number[];
}

export interface Week {
  start: string;
  peak: number | null;
  hits: number;
  adds: number;
  dels: number;
}

export interface ThreadBest {
  /** The thread's row in the database. */
  thread: number;
  title: string | null;
  project: string;
  at: number;
  value: number;
}

export interface Stats {
  range: Range;
  empty: boolean;
  unit: Unit;
  tokens_since: string | null;
  tokens: number;
  prior_tokens: number | null;
  cost: number;
  currency: string;
  turns: number;
  threads: number;
  projects: number;
  active_days: number;
  span_days: number;
  agent_ms: number;
  median_turn_ms: number;
  allowed: number;
  denied: number;
  top_project: string | null;
  heat: Day[];
  heat_steps: [number, number, number];
  heat_turn_steps: [number, number, number];
  streak: number;
  longest_streak: number;
  hours: number[];
  weekdays: number[];
  spend: Spend;
  projects_top: ProjectStat[];
  projects_rest: ProjectStat | null;
  models: [string, number][];
  tools: [string, number, number][];
  weeks: Week[];
  cache: Tokens;
  bests: { longest: ThreadBest | null; priciest: ThreadBest | null; most_files: ThreadBest | null; biggest_day: Day | null };
  // Worked out by the backend beside the stats.
  levels: number[];
  part_of_day: string | null;
  late_share: number;
  peak_hour: number | null;
  projected: number | null;
}

export const RANGES: { range: Range; label: string; title: string; phrase: string }[] = [
  { range: "week", label: "7d", title: "Last 7 days", phrase: "Over the past week" },
  { range: "month", label: "30d", title: "Last 30 days", phrase: "Over the past 30 days" },
  { range: "quarter", label: "90d", title: "Last 90 days", phrase: "Over the past 90 days" },
  { range: "year", label: "1y", title: "Last 12 months", phrase: "Over the past year" },
  { range: "all", label: "All", title: "All time", phrase: "Since you started" },
];
export const rangeInfo = (r: Range) => RANGES.find((x) => x.range === r)!;
