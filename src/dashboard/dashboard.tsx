// The dashboard (dashboard.rs): what the agents have spent and done, across
// every project, in place of the threads and tabs ("✦ Chat" toggles it). Its
// numbers come from the turns kept in the database (src-tauri/src/stats.rs);
// this only lays them out.
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ipc, type Row } from "../ipc";
import { Spinner, Tooltip } from "../ui";
import { DiffBars, LimitBars, mix, Rhythm, Spark, SpendChart, TRIO_H, weekTip } from "./charts";
import { ago, amount, fmtDuration, fmtHours, fmtMoney, fmtTokens, fullDate, monthDay, monthDayYear, monthName, parseDate, plural, tilde, weekdayMonthDay } from "./format";
import { RANGES, rangeInfo, type Day, type Range, type Stats, type ThreadBest } from "./types";
import { useFades } from "./fade";
import "./dashboard.css";

export interface DashboardProps {
  /** Show a saved thread (by its row) and leave the dashboard; the shell's by default. */
  openThread?: (row: Row) => void;
}

/** Where a best's thread went: through `thread_place` to the shell's workspace. */
async function openStored(row: Row) {
  const place = await ipc.threadPlace(row);
  if (!place) return;
  const ws = await import("../app/workspace");
  await ws.goToThread(place.project, place.thread);
}

let home: string | null = null;
homeDir()
  .then((h) => (home = h.replace(/\/$/, "")))
  .catch(() => {});

export function Dashboard({ openThread = openStored }: DashboardProps) {
  const [range, setRange] = useState<Range>("month");
  const [stats, setStats] = useState<Stats | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  // Which bests' threads are still listed, to link to.
  const [listed, setListed] = useState<Set<number>>(new Set());
  const scroller = useRef<HTMLDivElement>(null);
  useFades(scroller);

  useEffect(() => {
    let live = true;
    // Read afresh as it opens; switching ranges works over what was read.
    invoke<Stats>("usage_stats", { range, reload: !opened })
      .then((s) => {
        if (!live) return;
        setStats(s);
        setOpened(true);
        const rows = [s.bests.longest, s.bests.priciest, s.bests.most_files].filter((b): b is ThreadBest => !!b).map((b) => b.thread);
        Promise.all(rows.map((r) => ipc.threadPlace(r).then((p) => (p ? r : null)).catch(() => null))).then((found) => live && setListed(new Set(found.filter((r): r is number => r != null))));
      })
      .catch((e) => live && setFailed(String(e)));
    return () => {
      live = false;
    };
  }, [range]);

  let page: ReactNode;
  if (failed) page = <Notice title="Nothing to show" body={failed} />;
  else if (!stats)
    page = (
      <div className="dash-loading">
        <Spinner size={12} />
        Reading usage…
      </div>
    );
  else if (stats.empty)
    page = (
      <>
        <Header s={stats} onRange={setRange} />
        <Notice title="Nothing counted yet" body="Usage is kept from now on: each turn an agent finishes adds its tokens, spend and tools here." />
      </>
    );
  else
    page = (
      <>
        <Header s={stats} onRange={setRange} />
        <Figures s={stats} />
        <Heat s={stats} />
        <div className="dash-pair">
          <div style={{ width: "42%", flexShrink: 0 }}>
            <RhythmSection s={stats} />
          </div>
          <div className="dash-grow">
            <SpendSection s={stats} />
          </div>
        </div>
        <div className="dash-pair">
          <div className="dash-grow">
            <Projects s={stats} />
          </div>
          <div style={{ width: "38%", flexShrink: 0 }}>
            <Mix s={stats} />
          </div>
        </div>
        <Trio s={stats} />
        <Bests s={stats} listed={listed} open={openThread} />
      </>
    );
  return (
    <div className="dash" data-testid="dashboard">
      <div className="dash-scroll" ref={scroller}>
        <div className="dash-page">{page}</div>
      </div>
    </div>
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────────

function SectionHead({ title, sub, tight }: { title: string; sub: string; tight?: boolean }) {
  return (
    <div className="dash-section-head" style={tight ? { marginBottom: 8 } : undefined}>
      <div className="dash-heading">{title}</div>
      <div className="dash-sub">{sub}</div>
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="dash-notice">
      <div className="dash-notice-title">{title}</div>
      <div className="dash-notice-body">{body}</div>
    </div>
  );
}

function Header({ s, onRange }: { s: Stats; onRange: (r: Range) => void }) {
  return (
    <div className="dash-header">
      <div className="dash-grow">
        <div className="dash-eyebrow">{rangeInfo(s.range).title.toUpperCase()}</div>
        {!s.empty && <Lede s={s} />}
      </div>
      <div className="dash-ranges" role="radiogroup" aria-label="Range">
        {RANGES.map(({ range, label }) => (
          <button key={range} type="button" role="radio" aria-checked={range === s.range} className="dash-range" data-on={range === s.range || undefined} onClick={() => onRange(range)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The opening sentence, its figures in bold. */
function Lede({ s }: { s: Stats }) {
  const out: ReactNode[] = [];
  const say = (t: string, bold = false) => out.push(bold ? <b key={out.length}>{t}</b> : t);
  if (s.unit === "tokens") {
    say(`${rangeInfo(s.range).phrase} you moved `);
    say(`${fmtTokens(s.tokens)} tokens`, true);
  } else {
    say(`${rangeInfo(s.range).phrase} you ran `);
    say(plural(s.turns, "turn"), true);
  }
  say(" through ");
  say(plural(s.threads, "thread"), true);
  say(" across ");
  say(plural(s.projects, "project"), true);
  if (s.cost > 0) {
    say(", for about ");
    say(fmtMoney(s.cost, s.currency), true);
  }
  say(".");
  if (s.unit === "turns" && s.tokens_since) {
    say(` Since tokens began to be counted on ${monthDay(parseDate(s.tokens_since))}, `);
    say(`${fmtTokens(s.tokens)} tokens`, true);
    say(".");
  }
  if (s.part_of_day) {
    say(" Most of it happens ");
    say(s.part_of_day, true);
    if (s.top_project && s.projects > 1) {
      say(", mostly in ");
      say(s.top_project, true);
    }
    say(".");
  }
  return <div className="dash-lede">{out}</div>;
}

function Figures({ s }: { s: Stats }) {
  const label = rangeInfo(s.range).label;
  const delta =
    s.prior_tokens != null && s.prior_tokens > 0
      ? (() => {
          const change = ((s.tokens - s.prior_tokens) / s.prior_tokens) * 100;
          return `${change >= 0 ? "+" : "−"}${Math.abs(change).toFixed(0)}% vs the ${label} before`;
        })()
      : null;
  const decided = s.allowed + s.denied;
  const cells: [string, string, string, string][] = [
    ["Tokens", fmtTokens(s.tokens), "", s.unit === "turns" && s.tokens_since ? `counted since ${monthDay(parseDate(s.tokens_since))}` : (delta ?? plural(s.turns, "turn"))],
    ["Spend", fmtMoney(s.cost, s.currency), "", s.active_days > 0 ? `${fmtMoney(s.cost / s.active_days, s.currency)} per active day` : ""],
    ["Active days", String(s.active_days), ` / ${s.span_days}`, `${((s.active_days / Math.max(s.span_days, 1)) * 100).toFixed(0)}% of days`],
    ["Agent time", fmtHours(s.agent_ms), "", `median turn ${fmtDuration(s.median_turn_ms)}`],
    ["Approvals", String(decided), "", decided > 0 ? `${((s.allowed / decided) * 100).toFixed(0)}% allowed · ${s.denied} denied` : "none asked"],
  ];
  return (
    <div className="dash-figures">
      {cells.map(([k, v, unit, note]) => (
        <div key={k} className="dash-figure">
          <div className="dash-small dash-muted">{k}</div>
          <div className="dash-figure-value">
            <span>{v}</span>
            <span className="dash-figure-unit">{unit}</span>
          </div>
          <div className="dash-small dash-quiet dash-truncate">{note}</div>
        </div>
      ))}
    </div>
  );
}

const levelColor = (l: number) => (l === 0 ? "var(--row-border)" : l >= 4 ? "var(--blue)" : mix("row-border", "blue", [0, 0.28, 0.52, 0.76][l]));

function Heat({ s }: { s: Stats }) {
  // Some days on the grid are from before tokens were counted.
  const mixed = s.heat.some((d) => d.turns > 0 && !d.counted);
  const weeks = Math.floor(s.heat.length / 7);
  const months: ReactNode[] = [];
  let lastMonth: number | null = null;
  for (let w = 0; w < Math.max(weeks - 2, 0); w++) {
    const day = parseDate(s.heat[w * 7].date);
    if (lastMonth !== day.getMonth() && day.getDate() <= 7) {
      lastMonth = day.getMonth();
      months.push(
        <div key={w} className="dash-heat-month" style={{ left: `${(w / weeks) * 100}%` }}>
          {monthName(day)}
        </div>,
      );
    }
  }
  const active = s.heat.filter((d) => d.turns > 0).length;
  const counted = s.heat.filter((d) => d.counted);
  const perDay = counted.length ? Math.floor(counted.reduce((a, d) => a + d.tokens, 0) / counted.length) : 0;
  const sub =
    s.tokens_since && mixed
      ? `${active} active days in the last year · shaded by turns before ${monthDay(parseDate(s.tokens_since))}, by tokens since`
      : `${active} active days in the last year · ${fmtTokens(perDay)} tokens on an average one`;
  const daysWord = (n: number) => (n === 1 ? "day" : "days");
  const streakBar = (f: number) => (
    <div className="dash-streak-bar">
      <div style={{ width: `${Math.min(Math.max(f, 0), 1) * 100}%` }} />
    </div>
  );
  const stat = (k: string, v: string, unit: string) => (
    <>
      <div className="dash-small dash-muted">{k}</div>
      <div className="dash-stat">
        <span className="dash-stat-value">{v}</span>
        <span className="dash-sub">{unit}</span>
      </div>
    </>
  );
  return (
    <div className="dash-section">
      <SectionHead title="Activity" sub={sub} />
      <div className="dash-heat-row">
        <div className="dash-grow">
          <div className="dash-flex">
            <div style={{ width: 26, flexShrink: 0 }} />
            <div className="dash-heat-months">{months}</div>
          </div>
          <div className="dash-flex" style={{ marginTop: 4, alignItems: "flex-start" }}>
            <div className="dash-heat-days">
              {["", "Mon", "", "Wed", "", "Fri", ""].map((t, i) => (
                <div key={i}>{t}</div>
              ))}
            </div>
            <div className="dash-heat-grid">
              {Array.from({ length: weeks }, (_, w) => (
                <div key={w} className="dash-heat-week">
                  {Array.from({ length: 7 }, (_, d) => {
                    const i = w * 7 + d;
                    const day = s.heat[i];
                    if (day.future) return <div key={d} className="dash-heat-cell" data-future />;
                    return (
                      <Tooltip key={d} content={<HeatTip day={day} />}>
                        <div className="dash-heat-cell" style={{ background: levelColor(s.levels[i] ?? 0) }} />
                      </Tooltip>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <div className="dash-heat-legend">
            <div style={{ marginRight: 3 }}>{mixed ? "Less" : "Fewer tokens"}</div>
            {[0, 1, 2, 3, 4].map((l) => (
              <div key={l} className="dash-heat-cell" style={{ width: 11, background: levelColor(l) }} />
            ))}
            <div style={{ marginLeft: 3 }}>More</div>
          </div>
        </div>
        <div className="dash-heat-side">
          <div>
            {stat("Current streak", String(s.streak), daysWord(s.streak))}
            {streakBar(s.streak / Math.max(s.longest_streak, 1))}
          </div>
          <div>
            {stat("Longest streak", String(s.longest_streak), daysWord(s.longest_streak))}
            {streakBar(1)}
          </div>
          {s.bests.biggest_day && <div>{stat("Biggest day", fmtTokens(s.bests.biggest_day.tokens), monthDayYear(parseDate(s.bests.biggest_day.date)))}</div>}
        </div>
      </div>
    </div>
  );
}

/** A day on the grid, up close: the same width every time, so it doesn't jump about. */
function HeatTip({ day }: { day: Day }) {
  const SHOWN = 4;
  const total = day.turns === 0 ? "Nothing" : day.counted ? `${fmtTokens(day.tokens)} tokens` : plural(day.turns, "turn");
  const detail = day.turns === 0 ? null : day.counted ? `${plural(day.turns, "turn")} · ${plural(day.threads, "thread")}` : `${plural(day.threads, "thread")} · before tokens were counted`;
  const more = Math.max(day.projects.length - SHOWN, 0);
  const name = (path: string) => (path ? (path.split("/").filter(Boolean).pop() ?? path) : "Chats");
  return (
    <div className="dash-heat-tip">
      <div className="dash-flex" style={{ gap: 8 }}>
        <div className="dash-grow dash-strong">{weekdayMonthDay(parseDate(day.date))}</div>
        <div>{total}</div>
      </div>
      {detail && <div className="dash-small dash-quiet">{detail}</div>}
      {day.projects.length > 0 && (
        <>
          <div className="dash-tip-rule" />
          {day.projects.slice(0, SHOWN).map(([path, tokens, turns]) => (
            <div key={path} className="dash-flex" style={{ gap: 8 }}>
              <div className="dash-grow dash-truncate">{name(path)}</div>
              <div className="dash-muted">{tokens > 0 ? fmtTokens(tokens) : plural(turns, "turn")}</div>
            </div>
          ))}
          {more > 0 && <div className="dash-small dash-quiet">{`+ ${more} more`}</div>}
        </>
      )}
    </div>
  );
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function RhythmSection({ s }: { s: Stats }) {
  const positive = [0, 1, 2, 3, 4, 5, 6].filter((i) => s.weekdays[i] > 0);
  const busiest = positive.length ? positive.reduce((a, b) => (s.weekdays[b] >= s.weekdays[a] ? b : a)) : null;
  const quietest = positive.length ? positive.reduce((a, b) => (s.weekdays[b] < s.weekdays[a] ? b : a)) : null;
  const facts: [string, string][] = [
    ["After 9 pm", `${Math.round(s.late_share * 100)}% of ${s.unit}`],
    ["Median turn", fmtDuration(s.median_turn_ms)],
    ["Busiest day", busiest != null ? WEEKDAYS[busiest] : "—"],
    ["Quietest day", quietest != null ? WEEKDAYS[quietest] : "—"],
  ];
  const maxDay = Math.max(1, ...s.weekdays);
  return (
    <div>
      <SectionHead title="Daily rhythm" sub={`${s.unit === "tokens" ? "tokens of turns" : "turns"} by the hour they start`} />
      <div className="dash-flex" style={{ gap: 20 }}>
        <Rhythm s={s} />
        <div className="dash-grow">
          {facts.map(([k, v]) => (
            <div key={k} className="dash-fact">
              <div className="dash-muted">{k}</div>
              <div style={{ whiteSpace: "nowrap" }}>{v}</div>
            </div>
          ))}
          <div className="dash-week">
            {s.weekdays.map((v, i) => (
              <Tooltip key={i} content={`${WEEKDAYS[i]} · ${amount(s.unit, v)} ${s.unit}`}>
                <div className="dash-weekday">
                  <div style={{ height: Math.max((v / maxDay) * 40, v > 0 ? 2 : 0), background: i === busiest ? "var(--blue)" : mix("row-border", "blue", 0.6) }} />
                  <div className="dash-tiny dash-quiet">{"SMTWTFS"[i]}</div>
                </div>
              </Tooltip>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function SpendSection({ s }: { s: Stats }) {
  const spend = s.spend;
  const projected = s.projected ?? 0;
  const soFar = spend.this[spend.this.length - 1] ?? 0;
  return (
    <div>
      <div className="dash-section-head" style={{ alignItems: "center" }}>
        <div className="dash-heading">{`Spend in ${spend.month}`}</div>
        <div className="dash-legend">
          <span>
            <i style={{ background: "var(--text)" }} />
            {spend.month}
          </span>
          {spend.last && (
            <span>
              <i style={{ background: "var(--quiet)" }} />
              {spend.last_month}
            </span>
          )}
        </div>
      </div>
      <SpendChart spend={spend} projected={projected} currency={s.currency} />
      <div className="dash-spend-foot">
        <span>{`${fmtMoney(soFar, s.currency)} so far`}</span>
        <span>{`${fmtMoney(projected, s.currency)} at this pace`}</span>
      </div>
    </div>
  );
}

function Projects({ s }: { s: Stats }) {
  const top = Math.max(s.projects_top[0]?.weight ?? 1, 1);
  const all = Math.max([...s.projects_top, ...(s.projects_rest ? [s.projects_rest] : [])].reduce((a, p) => a + p.weight, 0), 1);
  const byTurns = s.unit === "turns";
  const rows = [...s.projects_top.map((p) => [p, false] as const), ...(s.projects_rest ? [[s.projects_rest, true] as const] : [])];
  return (
    <div>
      <SectionHead title="Top projects" sub={`by ${s.unit}`} />
      <div className="dash-table-head">
        <div style={{ width: 22 }} />
        <div className="dash-grow">Project</div>
        <div style={{ width: 110 }}>Share</div>
        <div className="dash-num" style={{ width: 64 }}>
          {byTurns ? "Turns" : "Tokens"}
        </div>
        <div className="dash-num" style={{ width: 64 }}>
          Spend
        </div>
        <div className="dash-num" style={{ width: 60 }}>
          Threads
        </div>
        <div style={{ width: 100, paddingLeft: 16 }}>30 days</div>
      </div>
      {rows.map(([p, rest], i) => {
        const tip = `${p.name} · ${((p.weight / all) * 100).toFixed(0)}% of ${s.unit} · ${fmtTokens(p.tokens)} tokens · last active ${ago(p.last_active)}`;
        const detail = rest || !p.path ? "" : tilde(p.path, home);
        return (
          <Tooltip key={i} content={tip}>
            <div className="dash-table-row">
              <div className="dash-small dash-quiet" style={{ width: 22, paddingLeft: 4 }}>
                {rest ? "" : i + 1}
              </div>
              <div className="dash-grow">
                <div className="dash-truncate" style={{ fontWeight: "var(--ui-medium)" }}>
                  {p.name}
                </div>
                {detail && <div className="dash-small dash-quiet dash-truncate">{detail}</div>}
              </div>
              <div style={{ width: 110, paddingRight: 10 }}>
                <div className="dash-share">
                  <div style={{ width: `${(p.weight / top) * 100}%`, background: rest ? "var(--quiet)" : "var(--blue)" }} />
                </div>
              </div>
              <div className="dash-num" style={{ width: 64 }}>
                {byTurns ? p.turns : fmtTokens(p.tokens)}
              </div>
              <div className="dash-num" style={{ width: 64 }}>
                {fmtMoney(p.cost, s.currency)}
              </div>
              <div className="dash-num" style={{ width: 60 }}>
                {p.threads}
              </div>
              <div style={{ width: 100, paddingLeft: 16, height: 20 }}>
                <Spark daily={p.daily} />
              </div>
            </div>
          </Tooltip>
        );
      })}
    </div>
  );
}

function Mix({ s }: { s: Stats }) {
  // Adjacent colours were picked to stay apart for colour-blind readers.
  const hues = ["var(--lane-1)", "var(--lane-2)", "var(--lane-0)"];
  const total = Math.max(s.models.reduce((a, m) => a + m[1], 0), 1);
  const shown: [string, number, string][] = s.models.slice(0, 3).map(([n, v], i) => [n, v, hues[i]]);
  const other = s.models.slice(3).reduce((a, m) => a + m[1], 0);
  if (other > 0) shown.push(["Other", other, "var(--quiet)"]);
  const max = Math.max(s.tools[0]?.[1] ?? 1, 1);
  const TICKS = 20;
  return (
    <div>
      <SectionHead title="Model mix" sub="share of output tokens" />
      {shown.length === 0 ? (
        <div className="dash-muted">No model reported yet.</div>
      ) : (
        <>
          <div className="dash-models">
            {shown.map(([name, v, hue]) => (
              <Tooltip key={name} content={`${name} · ${((v / total) * 100).toFixed(0)}% · ${fmtTokens(v)} output tokens`}>
                <div className="dash-model" style={{ width: `${(v / total) * 100}%`, background: hue }} />
              </Tooltip>
            ))}
          </div>
          <div className="dash-model-labels">
            {shown.map(([name, v, hue]) => {
              const share = v / total;
              return (
                <div key={name} style={{ width: `${Math.max(share, 0.2) * 100}%` }} className="dash-model-label">
                  <div className="dash-model-share">{`${(share * 100).toFixed(0)}%`}</div>
                  <div className="dash-flex dash-small dash-muted" style={{ gap: 5 }}>
                    <i className="dash-swatch" style={{ background: hue }} />
                    <span className="dash-truncate">{name}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
      <div style={{ marginTop: 30 }}>
        <SectionHead title="What the agent reached for" sub="tool calls" tight />
        {s.tools.slice(0, 8).map(([name, calls, denied]) => {
          const on = Math.ceil((calls / max) * TICKS);
          const red = denied > 0 ? Math.max(Math.ceil((denied / Math.max(calls, 1)) * on), 1) : 0;
          return (
            <Tooltip key={name} content={`${name} · ${calls} calls${denied > 0 ? ` · ${denied} denied` : ""}`}>
              <div className="dash-tool">
                <div style={{ width: 64 }}>{name}</div>
                <div className="dash-ticks">
                  {Array.from({ length: TICKS }, (_, t) => (
                    <i key={t} style={{ background: t >= on ? "var(--row-border)" : t >= on - red ? "var(--red)" : "color-mix(in srgb, var(--text) 75%, transparent)" }} />
                  ))}
                </div>
                <div className="dash-num dash-muted" style={{ width: 48 }}>
                  {fmtTokens(calls)}
                </div>
              </div>
            </Tooltip>
          );
        })}
        <div className="dash-tools-note">
          <i />
          red ticks are calls you denied
        </div>
      </div>
    </div>
  );
}

function Trio({ s }: { s: Stats }) {
  const n = Math.max(s.weeks.length, 1);
  const hits = (tip: (i: number) => string) =>
    s.weeks.map((w, i) => (
      <Tooltip key={w.start} content={tip(i)}>
        <div className="dash-hit" style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%` }} />
      </Tooltip>
    ));
  const title = (t: string, sub: string) => (
    <div style={{ marginBottom: 14 }}>
      <div className="dash-trio-title">{t}</div>
      <div className="dash-small dash-muted">{sub}</div>
    </div>
  );
  const firstWeek = s.weeks[0] ? monthDay(parseDate(s.weeks[0].start)) : "";
  const anyLimits = s.weeks.some((w) => w.peak != null || w.hits > 0);
  const c = s.cache;
  const inputAll = Math.max(c.input + c.cache_read + c.cache_write, 1);
  const seg = (v: number, color: string, name: string) => (
    <Tooltip content={`${name} · ${fmtTokens(v)} tokens`}>
      <div className="dash-seg" style={{ width: `${(v / inputAll) * 100}%`, background: color }} />
    </Tooltip>
  );
  const kv = (k: string, v: string) => (
    <div className="dash-kv">
      <span>{k}</span>
      <span style={{ color: "var(--text)" }}>{v}</span>
    </div>
  );
  const adds = s.weeks.reduce((a, w) => a + w.adds, 0);
  const dels = s.weeks.reduce((a, w) => a + w.dels, 0);
  return (
    <div className="dash-trio">
      <div className="dash-trio-cell">
        {title("Limit pressure", "peak weekly limit used, last 12 weeks")}
        {anyLimits ? (
          <>
            <div style={{ position: "relative", height: TRIO_H }}>
              <LimitBars weeks={s.weeks} />
              {hits((i) => {
                const w = s.weeks[i];
                return `${weekTip(w)} · peak ${w.peak != null ? `${w.peak.toFixed(0)}%` : "—"} · five-hour limit hit ${w.hits}×`;
              })}
            </div>
            <div className="dash-axis">
              <span>{firstWeek}</span>
              <span>• five-hour limit hit · this week</span>
            </div>
          </>
        ) : (
          <div className="dash-muted dash-12">No limit readings yet. Claude subscriptions report them as you work.</div>
        )}
      </div>
      <div className="dash-trio-cell">
        {title("Cache", "input tokens served from the prompt cache")}
        <div className="dash-cache-share">
          <span>{((c.cache_read / inputAll) * 100).toFixed(0)}</span>
          <span className="dash-cache-pct">%</span>
        </div>
        <div className="dash-cache-bar">
          {seg(c.cache_read, "var(--blue)", "Cache reads")}
          {seg(c.cache_write, mix("row-border", "blue", 0.45), "Cache writes")}
          {seg(c.input, "var(--row-border)", "Uncached input")}
        </div>
        {kv("Reads", fmtTokens(c.cache_read))}
        {kv("Writes", fmtTokens(c.cache_write))}
        {kv("Uncached input", fmtTokens(c.input))}
      </div>
      <div className="dash-trio-cell">
        {title("Code changed", "lines the agent added and removed, by week")}
        <div style={{ position: "relative", height: TRIO_H }}>
          <DiffBars weeks={s.weeks} />
          {hits((i) => `${weekTip(s.weeks[i])} · +${s.weeks[i].adds} −${s.weeks[i].dels}`)}
        </div>
        <div className="dash-axis">
          <span className="dash-flex" style={{ gap: 8 }}>
            <span style={{ color: "var(--green)" }}>{`+${adds}`}</span>
            <span style={{ color: "var(--red)" }}>{`−${dels}`}</span>
          </span>
          <span>{`net ${adds >= dels ? "+" : "−"}${Math.abs(adds - dels)}`}</span>
        </div>
      </div>
    </div>
  );
}

function Bests({ s, listed, open }: { s: Stats; listed: Set<number>; open: (row: Row) => void }) {
  const date = (ms: number) => monthDay(new Date(ms));
  const best = (k: string, b: ThreadBest | null, value: (v: number) => string) =>
    b ? (
      <Record
        k={k}
        v={value(b.value)}
        title={b.title ?? "A deleted thread"}
        detail={`${b.project} · ${date(b.at)}`}
        link={
          listed.has(b.thread) ? (
            <button type="button" className="dash-link" onClick={() => open(b.thread)}>
              Open thread →
            </button>
          ) : null
        }
      />
    ) : (
      <Record k={k} v="—" title="Nothing yet" detail="" />
    );
  const big = s.bests.biggest_day;
  return (
    <div className="dash-section">
      <SectionHead title="Personal bests" sub="all time" />
      <div className="dash-flex" style={{ alignItems: "flex-start" }}>
        {best("Longest thread", s.bests.longest, fmtDuration)}
        {best("Priciest thread", s.bests.priciest, (v) => fmtMoney(v, s.currency))}
        {best("Most files edited", s.bests.most_files, (v) => String(Math.trunc(v)))}
        {big && <Record k="Biggest day" v={fmtTokens(big.tokens)} title={fullDate(parseDate(big.date))} detail={`tokens across ${big.threads} thread${big.threads === 1 ? "" : "s"}`} />}
      </div>
    </div>
  );
}

function Record({ k, v, title, detail, link }: { k: string; v: string; title: string; detail: string; link?: ReactNode }) {
  return (
    <div className="dash-record">
      <div className="dash-small dash-quiet">{k.toUpperCase()}</div>
      <div className="dash-record-value">{v}</div>
      <div className="dash-12 dash-truncate">{title}</div>
      <div className="dash-small dash-muted dash-truncate">{detail}</div>
      {link}
    </div>
  );
}

