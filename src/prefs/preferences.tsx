// The settings window (preferences.rs), framed like the main window:
// sections down the left under a search box, folding to their icons, and the
// section picked on one sheet, its rows in groups, each a name, a
// description and a control. Searching lists the matching rows from every
// section. Every change is saved at once; every window hears it.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ipc, onWindow, useSettings, type Settings } from "../ipc";
import { highlightHtml, loadLanguage } from "../markdown/highlight";
import { throwConfetti } from "../git/confetti";
import { Icon, isMac, MenuPopover, Overlays, SearchInput, Switch, Tooltip, type IconName, type MenuEntry } from "../ui";
import { applyFonts, DEFAULT_MONO, installedFonts, MONO_SIZE, monoStack, SUGGESTED_MONO, SUGGESTED_UI, SYSTEM_UI, UI_SIZE, uiStack, WEIGHTS } from "./fonts";
import * as R from "./rows";
import { useFades } from "../dashboard/fade";
import "./prefs.css";

/** The page's width at most, and the room around it on the sheet. */
const PAGE = 598;
const MARGIN = 24;
const INSET = 12;
const GAP = 24;
const SIDEBAR = 212;
const RAIL = 52;
const RIM = 6;
const CURVE = 16;
/** Before the title on macOS, the traffic lights; elsewhere a little room. */
const TITLE_PADDING = isMac ? 80 : 12;
/** The window's own buttons at the right, off macOS. */
const WINDOW_BUTTONS = isMac ? 0 : 102;
const TOGGLE = 40;

const SAMPLE = "fn open(&mut self, kind: TabKind) -> usize {\n\t// Focus the tab if it's already open.\n\tself.tabs.iter().position(|t| t.kind == kind).unwrap_or(0)\n}";

type FontRole = "ui" | "mono" | "editor" | "terminal";

const update = (patch: Partial<Settings>) => ipc.updateSettings(patch).catch((e) => console.error("settings", e));

/** Goes from 0 to 1 as `on` turns true, and back, on the panels' quart. */
function useFold(on: boolean): number {
  const [value, setValue] = useState(on ? 1 : 0);
  const current = useRef(value);
  useEffect(() => {
    const from = current.current;
    const to = on ? 1 : 0;
    if (from === to) return;
    const lasts = on ? 355 : 310;
    const began = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - began) / lasts);
      const eased = 1 - Math.pow(1 - t, 4);
      current.current = from + (to - from) * eased;
      setValue(current.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [on]);
  return value;
}

function useWidth(): number {
  const [width, setWidth] = useState(innerWidth);
  useEffect(() => {
    const fit = () => setWidth(innerWidth);
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, []);
  return width;
}

/** `text` with what the search found in it marked. */
function Found({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const out: ReactNode[] = [];
  const lower = text.toLowerCase();
  let at = 0;
  for (let hit = lower.indexOf(query); hit >= 0; hit = lower.indexOf(query, at)) {
    if (hit > at) out.push(text.slice(at, hit));
    out.push(<mark key={hit}>{text.slice(hit, hit + query.length)}</mark>);
    at = hit + query.length;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

/** Choices are as wide as their names, which grow with the interface. */
const wide = (width: number, settings: Settings | null) => (width * (settings?.ui_font_size ?? UI_SIZE)) / UI_SIZE;

export function Preferences() {
  const settings = useSettings();
  const [section, setSection] = useState<R.Section>("Appearance");
  const [search, setSearch] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  useFades(scroller);
  const folded = settings?.settings_folded ?? false;
  const open = useFold(!folded);
  const width = useWidth();
  const query = search.trim().toLowerCase();
  const searching = query !== "";

  useEffect(() => applyFonts(settings), [settings]);
  useEffect(() => {
    document.title = "Settings";
    // Folded, the search box isn't there to type in.
    if (!folded) searchBox.current?.focus();
  }, []);

  const fold = (to: boolean) => update({ settings_folded: to });
  // Unfolded from the search icon: the box takes the keys once it's drawn, which waits on the setting coming back.
  const wantSearch = useRef(false);
  useEffect(() => {
    if (!wantSearch.current || !searchBox.current) return;
    wantSearch.current = false;
    searchBox.current.focus();
  });
  const close = () => getCurrentWindow().close().catch(() => {});
  // The menu bar's shortcuts come as the menu's events: ⌘W closes, ⌘B folds; ⌘, is already here.
  const actions = useRef({ fold, close, folded });
  actions.current = { fold, close, folded };
  useEffect(
    () =>
      onWindow("menu", ({ action }) => {
        if (action === "close_tab") actions.current.close();
        else if (action === "toggle_threads") actions.current.fold(!actions.current.folded);
      }),
    [],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const showSection = (s: R.Section) => {
    setSection(s);
    setSearch("");
    scroller.current?.scrollTo({ top: 0 });
  };

  const rows = useMemo(() => (settings ? prefRows(settings) : []), [settings]);

  // Where the title stands taller than the sheet beside it, an inward curve joins the two.
  const side = RAIL + (SIDEBAR - RAIL) * open;
  const start = Math.max(side, TITLE_PADDING + TOGGLE);
  const end = Math.max(WINDOW_BUTTONS, RIM);
  const [left, right] = [start - side, end - RIM].map((step) => Math.min(step / 2, CURVE));
  // The page keeps its width, centred, as the sheet grows.
  const sheet = width - side - RIM;
  const page = Math.min(sheet - MARGIN * 2, PAGE);
  const margin = (sheet - page) / 2;

  const customised = !!settings && (settings.ui_font != null || settings.mono_font != null || settings.ui_font_size != null || settings.mono_font_size != null || settings.ui_font_weight != null || settings.mono_font_weight != null);

  let body: ReactNode;
  if (searching) {
    const hits = rows.filter((r) => R.matches(r, query));
    body = hits.length ? (
      groups(hits, (r) => `${r.section} · ${r.group}`).map(([title, together]) => (
        <Group key={title} title={title}>
          {together.map((r) => (
            <Setting key={r.title} row={r} page={page} query={query} />
          ))}
        </Group>
      ))
    ) : (
      <div className="prefs-none">
        <div className="prefs-none-title">No settings match “{query}”</div>
        <div className="prefs-label">Anything without a control here is in settings.json.</div>
      </div>
    );
  } else {
    body = (
      <>
        {section === "Appearance" && <Preview page={page} settings={settings} />}
        {groups(
          rows.filter((r) => r.section === section),
          (r) => r.group,
        ).map(([title, together]) => (
          <Group key={title} title={title}>
            {together.map((r) => (
              <Setting key={r.title} row={r} page={page} query="" />
            ))}
          </Group>
        ))}
      </>
    );
  }

  return (
    <div className="prefs">
      <div className="prefs-bar" data-tauri-drag-region>
        <div className="prefs-bar-toggle" style={{ width: start - TITLE_PADDING, marginLeft: TITLE_PADDING }} data-tauri-drag-region>
          <Tooltip content="Toggle sidebar" keys="secondary-b">
            <button type="button" className="prefs-toggle" data-on={folded || undefined} aria-label="Toggle sidebar" onClick={() => fold(!folded)}>
              <Icon name="panel-left" size={14} />
            </button>
          </Tooltip>
        </div>
        <div
          className="prefs-title"
          data-tauri-drag-region
          style={{ marginRight: end - WINDOW_BUTTONS, paddingLeft: Math.max(side + margin + INSET - start, 16), paddingRight: Math.max(margin - (end - RIM), 8) }}
        >
          <div className="prefs-joint" style={{ width: left, height: left, left: -left }}>
            <div style={{ borderBottomRightRadius: left }} />
          </div>
          <div className="prefs-joint" style={{ width: right, height: right, right: -right }}>
            <div style={{ borderBottomLeftRadius: right }} />
          </div>
          <div className="prefs-title-text" data-tauri-drag-region>
            {searching ? "Results" : section}
          </div>
          {!searching && section === "Appearance" && customised && (
            <button
              type="button"
              className="prefs-reset"
              onClick={() => update({ ui_font: null, mono_font: null, ui_font_size: null, mono_font_size: null, ui_font_weight: null, mono_font_weight: null })}
            >
              Restore defaults
            </button>
          )}
        </div>
      </div>
      <div className="prefs-body">
        <Sidebar
          width={side}
          open={open}
          query={query}
          search={search}
          setSearch={setSearch}
          searchBox={searchBox}
          rows={rows}
          section={section}
          onSection={showSection}
          onUnfold={() => {
            wantSearch.current = true;
            fold(false);
          }}
        />
        <div className="prefs-sheet" style={{ borderTopLeftRadius: left, borderTopRightRadius: right }}>
          <div className="prefs-scroll" ref={scroller} style={{ paddingLeft: margin }}>
            <div className="prefs-page" style={{ width: page }}>
              {body}
            </div>
          </div>
        </div>
      </div>
      <Overlays />
    </div>
  );
}

/** Rows in their groups, in order: a group is a run of rows with the same key. */
function groups(rows: R.Row[], key: (r: R.Row) => string): [string, R.Row[]][] {
  const out: [string, R.Row[]][] = [];
  for (const r of rows) {
    const k = key(r);
    const last = out[out.length - 1];
    if (last && last[0] === k) last[1].push(r);
    else out.push([k, [r]]);
  }
  return out;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="prefs-group">
      <div className="prefs-group-title">{title}</div>
      <div className="prefs-group-rows">{children}</div>
    </div>
  );
}

function Setting({ row, page, query }: { row: R.Row; page: number; query: string }) {
  return (
    <div className="prefs-row" data-row={row.title}>
      <div className="prefs-row-text" style={{ width: Math.max(page - INSET * 2 - GAP - row.width, 120) }}>
        <div className="prefs-row-title">
          <Found text={row.title} query={query} />
        </div>
        <div className="prefs-row-description">
          <Found text={row.description} query={query} />
        </div>
      </div>
      <div className="prefs-row-control">{row.control}</div>
    </div>
  );
}

function Sidebar(props: {
  width: number;
  open: number;
  query: string;
  search: string;
  setSearch: (s: string) => void;
  searchBox: React.RefObject<HTMLInputElement | null>;
  rows: R.Row[];
  section: R.Section;
  onSection: (s: R.Section) => void;
  onUnfold: () => void;
}) {
  const { width, open, query, rows } = props;
  const folded = open === 0;
  const searching = query !== "";
  const entry = (key: string, icon: IconName, name: string, on: boolean, count: number, onClick: () => void, extra = "") => {
    const button = (
      <button
        key={key}
        type="button"
        className={`prefs-entry ${extra}`}
        data-on={on || undefined}
        style={{ paddingLeft: 8 + 3 * (1 - open), paddingRight: 8 + 3 * (1 - open) }}
        onClick={onClick}
        aria-label={name}
      >
        <Icon name={icon} size={14} className="prefs-entry-icon" />
        {!folded && (
          <span className="prefs-entry-name" style={{ opacity: open }}>
            {name}
          </span>
        )}
        {!folded && count > 0 && (
          <span className="prefs-entry-count" style={{ opacity: open }}>
            {count}
          </span>
        )}
      </button>
    );
    return folded ? (
      <Tooltip key={key} content={name} side="right">
        {button}
      </Tooltip>
    ) : (
      button
    );
  };
  return (
    <div className="prefs-sidebar" style={{ width }}>
      {folded ? (
        entry("search", "search", "Search settings", searching, 0, props.onUnfold, "prefs-entry-search")
      ) : (
        <div className="prefs-search">
          <SearchInput ref={props.searchBox} plain value={props.search} onChange={props.setSearch} placeholder="Search settings…" aria-label="Search settings" />
        </div>
      )}
      <div className="prefs-sections">
        {R.SECTIONS.map(({ name, icon }) =>
          entry(
            name,
            icon,
            name,
            !searching && props.section === name,
            searching ? rows.filter((r) => r.section === name && R.matches(r, query)).length : 0,
            () => props.onSection(name),
          ),
        )}
      </div>
      <div className="prefs-spacer" />
      {entry("file", "file-json", "Edit settings.json", false, 0, () => invoke("edit_settings_file").catch((e) => console.error("settings.json", e)), "prefs-entry-file")}
    </div>
  );
}

/** Prose in the interface font and highlighted code in the code font. */
function Preview({ page, settings }: { page: number; settings: Settings | null }) {
  const [html, setHtml] = useState<string | null>(null);
  const tab = settings?.tab_width ?? R.DEFAULT_TAB_WIDTH;
  const code = SAMPLE.replaceAll("\t", " ".repeat(tab));
  useEffect(() => {
    let live = true;
    loadLanguage("rust").then((language) => live && setHtml(highlightHtml(code, language)));
    return () => {
      live = false;
    };
  }, [code]);
  return (
    <Group title="Preview">
      <div className="prefs-preview">
        <div className="prefs-preview-prose" style={{ width: page - INSET * 2 }}>
          The chat tab stays pinned; files and diffs open beside it. Opening one that is already open focuses its tab.
        </div>
        <pre className="prefs-preview-code">{html == null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}</pre>
      </div>
    </Group>
  );
}

// ── Controls ───────────────────────────────────────────────────────────────

/** A few choices side by side, the one made lifted. */
function Choices<T extends string | number>({ name, all, now, onPick }: { name: string; all: [T, string][]; now: T; onPick: (v: T, at: DOMRect) => void }) {
  return (
    <div className="prefs-choices" role="radiogroup" aria-label={name}>
      {all.map(([value, label]) => (
        <button
          key={String(value)}
          type="button"
          role="radio"
          aria-checked={value === now}
          className="prefs-choice"
          data-on={value === now || undefined}
          onClick={(e) => onPick(value, e.currentTarget.getBoundingClientRect())}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** A menu's button: the choice made, a font's set in that font. */
function Picker({ label, family, entries, search, menuWidth, name }: { label: string; family: string; entries: () => MenuEntry[]; search?: string; menuWidth: number; name: string }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={trigger} type="button" className="prefs-picker" data-open={open || undefined} aria-label={name} aria-haspopup="menu" onClick={() => setOpen(!open)}>
        <span className="prefs-picker-label" style={{ fontFamily: family }}>
          {label}
        </span>
        <Icon name="chevrons-up-down" size={12} className="prefs-picker-chevron" />
      </button>
      <MenuPopover open={open} anchor={trigger.current} entries={entries} search={search} width={menuWidth} align="end" onClose={() => setOpen(false)} />
    </>
  );
}

const sizeOf = (s: Settings, role: FontRole): number => {
  const mono = s.mono_font_size ?? MONO_SIZE;
  return { ui: s.ui_font_size ?? UI_SIZE, mono, editor: s.editor_font_size ?? mono, terminal: s.terminal_font_size ?? mono }[role];
};
const SIZE_LIMITS: Record<FontRole, [number, number]> = { ui: [11, 16], mono: [10, 16], editor: [10, 16], terminal: [10, 18] };
const FONT_KEY = { ui: "ui_font", mono: "mono_font", editor: "editor_font", terminal: "terminal_font" } as const;
const SIZE_KEY = { ui: "ui_font_size", mono: "mono_font_size", editor: "editor_font_size", terminal: "terminal_font_size" } as const;

function Stepper({ s, role }: { s: Settings; role: FontRole }) {
  const size = sizeOf(s, role);
  const [min, max] = SIZE_LIMITS[role];
  const step = (sign: string, to: number, can: boolean, name: string) => (
    <button type="button" className="prefs-step" disabled={!can} aria-label={name} onClick={() => update({ [SIZE_KEY[role]]: to })}>
      {sign}
    </button>
  );
  return (
    <div className="prefs-stepper">
      {step("−", Math.max(size - 1, min), size > min, "Smaller")}
      <span className="prefs-stepper-value">{size.toFixed(0)}</span>
      {step("+", Math.min(size + 1, max), size < max, "Larger")}
    </div>
  );
}

/** The menu for one font: a default, suggestions that are installed, then everything. */
function fontEntries(s: Settings, role: FontRole, names: string[]): MenuEntry[] {
  const current = s[FONT_KEY[role]] ?? null;
  // Only the default and suggestions preview themselves: drawing every
  // installed family in its own face just to open the menu is slow.
  const item = (label: string, family: string | null, font?: string): MenuEntry => ({
    label,
    font,
    checked: current === family,
    onSelect: () => update({ [FONT_KEY[role]]: family }),
  });
  const [label, defaultFamily, suggested] =
    role === "ui"
      ? ["System default", SYSTEM_UI, SUGGESTED_UI]
      : role === "mono"
        ? [`${DEFAULT_MONO} (default)`, DEFAULT_MONO, SUGGESTED_MONO]
        : ["Same as code font", s.mono_font ?? DEFAULT_MONO, SUGGESTED_MONO];
  const out: MenuEntry[] = [item(label, null, role === "ui" ? SYSTEM_UI : monoStack(defaultFamily))];
  const installed = suggested.filter((f) => f !== defaultFamily && names.includes(f));
  if (installed.length) {
    out.push({ section: "Suggested" });
    out.push(...installed.map((f) => item(f, f, `"${f}"`)));
  }
  out.push("separator", { section: "All installed fonts" });
  out.push(...names.map((n) => item(n, n)));
  return out;
}

function FontControls({ s, role }: { s: Settings; role: FontRole }) {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    installedFonts().then(setNames);
  }, []);
  const chosen = s[FONT_KEY[role]];
  const [label, family] =
    role === "ui"
      ? [chosen ?? "System default", uiStack(chosen)]
      : role === "mono"
        ? [chosen ?? DEFAULT_MONO, monoStack(chosen)]
        : // Unset, it's words rather than a font's name.
          [chosen ?? "Same as code font", chosen ? monoStack(chosen) : uiStack(s.ui_font)];
  return (
    <div className="prefs-font">
      <Picker name={`${role} font`} label={label} family={family} entries={() => fontEntries(s, role, names)} search="Search fonts…" menuWidth={300} />
      <Stepper s={s} role={role} />
    </div>
  );
}

function WeightPicker({ s, role }: { s: Settings; role: "ui" | "mono" }) {
  const key = role === "ui" ? "ui_font_weight" : "mono_font_weight";
  const current = s[key] ?? 400;
  const label = WEIGHTS.find(([w]) => w === current)?.[1] ?? "Regular";
  return (
    <Picker
      name={role === "ui" ? "Interface font weight" : "Code font weight"}
      label={label}
      family={uiStack(s.ui_font)}
      menuWidth={R.PICKER}
      entries={() => WEIGHTS.map(([weight, name]) => ({ label: name, checked: current === weight, onSelect: () => update({ [key]: weight === 400 ? null : weight }) }))}
    />
  );
}

function Toggle({ on, onChange, name }: { on: boolean; onChange: (on: boolean) => void; name: string }) {
  return <Switch checked={on} onChange={onChange} aria-label={name} />;
}

/** Every setting, in the order the pages list them. */
function prefRows(s: Settings): R.Row[] {
  const C = R.COPY;
  const rows: R.Row[] = [
    R.row(C.ui, R.FONT, <FontControls s={s} role="ui" />),
    R.row(C.uiWeight, R.PICKER, <WeightPicker s={s} role="ui" />),
    R.row(C.mono, R.FONT, <FontControls s={s} role="mono" />),
    R.row(C.weight, R.PICKER, <WeightPicker s={s} role="mono" />),
    R.row(C.terminal, R.FONT, <FontControls s={s} role="terminal" />),
    R.row(C.editor, R.FONT, <FontControls s={s} role="editor" />),
    R.row(
      C.tabWidth,
      wide(130, s),
      <Choices name="Tab width" all={R.TAB_WIDTHS} now={s.tab_width ?? R.DEFAULT_TAB_WIDTH} onPick={(w) => update({ tab_width: w === R.DEFAULT_TAB_WIDTH ? null : w })} />,
    ),
    R.row(C.guides, R.SWITCH, <Toggle name="Indent guides" on={s.indent_guides !== false} onChange={(on) => update({ indent_guides: on ? null : false })} />),
    R.row(C.saveMode, wide(315, s), <Choices name="Save edits" all={R.saveModes()} now={s.save_mode} onPick={(m) => update({ save_mode: m })} />),
  ];
  if (s.save_mode === "after_delay") {
    rows.push(
      R.row(
        C.saveDelay,
        wide(180, s),
        <Choices name="Save delay" all={R.SAVE_DELAYS} now={s.save_delay_ms ?? R.DEFAULT_SAVE_DELAY} onPick={(ms) => update({ save_delay_ms: ms === R.DEFAULT_SAVE_DELAY ? null : ms })} />,
      ),
    );
  }
  rows.push(
    R.row(
      C.confetti,
      wide(275, s),
      <Choices
        name="Confetti on push"
        all={R.CONFETTI}
        now={s.confetti}
        onPick={(c, at) => {
          update({ confetti: c });
          // A taste of it, here: from the choice, or across the window.
          if (c !== "off") throwConfetti(c === "button" ? { x: at.left + at.width / 2, y: at.top + at.height / 2 } : null);
        }}
      />,
    ),
    R.row(C.followUp, wide(135, s), <Choices name="While the agent is working" all={R.FOLLOW_UP} now={s.follow_up_mode} onPick={(m) => update({ follow_up_mode: m })} />),
    R.row(C.activity, wide(230, s), <Choices name="Thinking and tool calls" all={R.ACTIVITY} now={s.activity} onPick={(m) => update({ activity: m })} />),
    R.row(C.scrubber, R.SWITCH, <Toggle name="Message scrubber" on={s.scrubber !== false} onChange={(on) => update({ scrubber: on ? null : false })} />),
    R.row(C.notify, R.SWITCH, <Toggle name="Notifications" on={s.notifications !== false} onChange={(on) => update({ notifications: on ? null : false })} />),
    R.row(
      C.missions,
      R.SWITCH,
      <Toggle
        name="Missions"
        on={s.missions !== false}
        onChange={(on) => {
          update({ missions: on ? null : false });
          // Turned off, a finished mission is put away with the card.
          if (!on) invoke("mission_put_away").catch(() => {});
        }}
      />,
    ),
  );
  return rows;
}

