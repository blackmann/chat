import { useState, type ReactNode } from "react";
import "./gallery.css";
import {
  ask,
  BranchChip,
  Button,
  Card,
  Checkbox,
  confirm,
  CountBadge,
  Divider,
  EmptyState,
  FileIcon,
  GLYPHS,
  Icon,
  IconToggle,
  Kbd,
  Line,
  Menu,
  MenuButton,
  Overlays,
  Pill,
  prompt,
  Pulse,
  Resizer,
  ScrollArea,
  SearchInput,
  SectionHeading,
  Segmented,
  Select,
  Slider,
  Spinner,
  Stat,
  Switch,
  TextInput,
  toast,
  ToastCard,
  Tooltip,
  useContextMenu,
  type MenuEntry,
} from "./index";

/*
 * Every component, in light and dark side by side, for checking the look
 * against the GPUI app. Open with #gallery.
 */

const PALETTE = [
  "background", "chrome", "panel", "border", "row-border", "text", "muted", "quiet", "code",
  "blue", "green", "amber", "orange", "red", "pink", "rose", "selected", "hover", "primary-text",
  "blue-tint", "green-tint", "amber-tint", "red-tint", "popover", "popover-hover", "popover-border",
  "fill-blue", "fill-amber", "fill-red",
];
const SYNTAX = ["fg", "comment", "red", "orange", "yellow", "green", "cyan", "blue", "purple"];
const FILES = ["src/main.rs", "app.tsx", "index.js", "README.md", "Cargo.toml", "package.json", "pnpm-lock.yaml", ".gitignore", "styles.css", "data.json", "logo.svg", "photo.png", "script.sh", "schema.sql", "notes.txt", "Makefile", ".env.local", "archive.zip", "config.yaml", "LICENSE"];

const EFFORT = ["Low", "Medium", "High", "Extra high", "Max"];

function menuEntries(checked: Set<string>, toggle: (name: string) => void): MenuEntry[] {
  return [
    { section: "Open with", action: { label: "Unset", onSelect: () => {} } },
    { label: "Visual Studio Code", icon: "file-code", detail: "⌘O", checked: true, onSelect: () => {} },
    { label: "Zed", icon: "zap", onSelect: () => {} },
    { label: "Terminal", icon: "terminal", shortcut: "⌃`", onSelect: () => {} },
    "separator",
    { section: "Branches" },
    { label: "main", icon: "branch", detail: "origin/main", dot: "var(--green)", onSelect: () => {} },
    { label: "feature", icon: "branch", detail: "blackmann/feature/very-long-branch-name-that-keeps-its-end", keepDetailEnd: true, onSelect: () => {} },
    { label: "Nested item", icon: "worktree", indent: 1, onSelect: () => {} },
    "separator",
    ...["Rust", "TypeScript", "Go"].map((name) => ({
      label: name,
      checked: checked.has(name),
      keepOpen: true,
      onSelect: () => toggle(name),
    })),
    "separator",
    { label: "Model", icon: "brain", description: "Which model the agent thinks with; the other half of effort.", submenu: [{ label: "Opus", checked: true }, { label: "Sonnet" }, { label: "Haiku", disabled: true }] },
    { label: "Menlo", font: "Menlo, monospace", detail: "font preview" },
    { label: "Can't do this now", icon: "stop", disabled: true },
    { query: (text) => ({ label: `Create branch “${text}”`, icon: "plus", onSelect: () => {} }) },
  ];
}

export function Gallery() {
  const [theme, setTheme] = useState<"system" | "light" | "dark">("system");
  const setScheme = (next: "system" | "light" | "dark") => {
    setTheme(next);
    if (next === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = next;
  };
  const context = useContextMenu(() => [
    { label: "Open", icon: "external-link", onSelect: () => {} },
    { label: "Copy path", icon: "copy", shortcut: "⌥⌘C", onSelect: () => {} },
    { label: "Reveal in Finder", icon: "folder-open", onSelect: () => {} },
    "separator",
    { label: "Move to Trash", icon: "trash", onSelect: () => {} },
  ]);

  return (
    <div className="gallery">
      <header className="gallery-bar">
        <Icon name="sparkle" style={{ color: "var(--blue)" }} />
        <strong>Chat design system</strong>
        <Divider />
        <Segmented
          aria-label="Theme for overlays"
          value={theme}
          onChange={setScheme}
          segments={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
        <Divider />
        <Button size="sm" onClick={() => toast({ title: "Pushed to origin/main", detail: "3 commits", tone: "done", actions: [{ label: "Create pull request", onSelect: () => {} }] })}>
          Toast
        </Button>
        <Button size="sm" onClick={() => toast({ title: "Couldn't pull", detail: "Your local changes to the following files would be overwritten by merge: src/main.rs", tone: "failed", actions: [{ label: "View output", onSelect: () => {} }] })}>
          Failed toast
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            const yes = await confirm({ title: "Move “notes.md” to the Trash?", detail: "You can restore it from the Trash.", action: "Move to Trash", danger: true });
            toast({ title: yes ? "Moved to Trash" : "Kept it", tone: yes ? "done" : "neutral" });
          }}
        >
          Confirm
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            const answer = await ask({
              title: "Save changes to “main.rs”?",
              detail: "Your changes will be lost if you don't save them.",
              choices: [
                { label: "Don't Save", value: "discard", aside: true },
                { label: "Save", value: "save", variant: "primary", default: true },
              ],
            });
            toast({ title: `Answer: ${answer ?? "cancel"}` });
          }}
        >
          Save?
        </Button>
        <Button
          size="sm"
          onClick={async () => {
            const name = await prompt({ title: "New branch", detail: "From main.", placeholder: "Branch name", action: "Create" });
            if (name) toast({ title: `Created ${name}`, tone: "done" });
          }}
        >
          Prompt
        </Button>
        <div className="gallery-context" onContextMenu={context.onContextMenu}>
          Right-click here
        </div>
        {context.menu}
      </header>
      <div className="gallery-columns">
        <Column scheme="light" />
        <Column scheme="dark" />
      </div>
      <Overlays />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="gallery-section">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Row({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <div className="gallery-row">
      {label && <span className="gallery-label">{label}</span>}
      {children}
    </div>
  );
}

function Column({ scheme }: { scheme: "light" | "dark" }) {
  const [on, setOn] = useState(true);
  const [check, setCheck] = useState<boolean | "mixed">(true);
  const [mode, setMode] = useState<"chat" | "code" | "split">("chat");
  const [effort, setEffort] = useState(2);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("resizer");
  const [font, setFont] = useState<string | null>("menlo");
  const [checked, setChecked] = useState(new Set(["Rust"]));
  const [width, setWidth] = useState(220);
  const toggle = (name: string) =>
    setChecked((now) => {
      const next = new Set(now);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const entries = () => menuEntries(checked, toggle);

  return (
    <div className={`gallery-column theme-${scheme}`}>
      <h2>{scheme === "light" ? "Light" : "Dark"}</h2>

      <Section title="Palette">
        <div className="swatches">
          {PALETTE.map((name) => (
            <div key={name} className="swatch">
              <span style={{ background: `var(--${name})` }} />
              {name}
            </div>
          ))}
        </div>
        <Row label="Lanes">
          {Array.from({ length: 8 }, (_, i) => (
            <span key={i} className="lane" style={{ background: `var(--lane-${i})` }}>
              {["CH", "TA", "MO", "ST", "AK", "BA", "IN", "GI"][i]}
            </span>
          ))}
        </Row>
        <pre className="code-sample selectable">
          <span style={{ color: "var(--syntax-comment)" }}>{"/// The frame around a thread.\n"}</span>
          <span style={{ color: "var(--syntax-keyword)" }}>pub fn </span>
          <span style={{ color: "var(--syntax-function)" }}>title</span>
          <span style={{ color: "var(--syntax-fg)" }}>(</span>
          <span style={{ color: "var(--syntax-variable-special)" }}>self</span>
          <span style={{ color: "var(--syntax-fg)" }}>) -&gt; </span>
          <span style={{ color: "var(--syntax-type)" }}>String</span>
          <span style={{ color: "var(--syntax-fg)" }}>{" {\n    "}</span>
          <span style={{ color: "var(--syntax-function)" }}>format!</span>
          <span style={{ color: "var(--syntax-fg)" }}>(</span>
          <span style={{ color: "var(--syntax-string)" }}>"{"{}"} · {"{}"}"</span>
          <span style={{ color: "var(--syntax-fg)" }}>, </span>
          <span style={{ color: "var(--syntax-number)" }}>42</span>
          <span style={{ color: "var(--syntax-fg)" }}>, </span>
          <span style={{ color: "var(--syntax-constant)" }}>true</span>
          <span style={{ color: "var(--syntax-fg)" }}>{")\n}"}</span>
        </pre>
        <Row label="Syntax">
          {SYNTAX.map((name) => (
            <span key={name} className="lane" style={{ background: `var(--syntax-${name})` }} title={name} />
          ))}
        </Row>
      </Section>

      <Section title="Type">
        <div>Interface, 13px: Chat-based code editing and detachable editor tabs</div>
        <div className="mono">Code, 12px: use gpui_component::tooltip::Tooltip;</div>
        <div style={{ fontSize: "var(--ui-12)", color: "var(--muted)" }}>Label, 12px muted · 589.2k left</div>
      </Section>

      <Section title="Icons">
        <div className="icon-grid">
          {GLYPHS.map((glyph) => (
            <Tooltip key={glyph} content={glyph}>
              <span className="icon-cell">
                <Icon name={glyph} />
              </span>
            </Tooltip>
          ))}
        </div>
        <Row label="Files">
          {FILES.map((file) => (
            <Tooltip key={file} content={file}>
              <span className="icon-cell">
                <FileIcon path={file} />
              </span>
            </Tooltip>
          ))}
        </Row>
      </Section>

      <Section title="Buttons">
        <Row label="Variants">
          <Button>Secondary</Button>
          <Button variant="outline">Outline</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="primary">Commit</Button>
          <Button variant="danger">Discard</Button>
          <Button variant="primary" disabled>
            Disabled
          </Button>
        </Row>
        <Row label="Sizes">
          <Button size="xs" variant="outline">
            View output
          </Button>
          <Button size="sm" icon="plus">
            New thread
          </Button>
          <Button size="md" variant="primary" icon="play">
            Run
          </Button>
          <Button size="lg" variant="outline" round icon="external-link">
            Open with
          </Button>
          <Button size="sm" loading>
            Pushing
          </Button>
        </Row>
        <Row label="Icon">
          <Button variant="ghost" size="xs" icon="x" tooltip="Close" />
          <Button variant="ghost" icon="chevron-left" tooltip="Go back" />
          <Button variant="ghost" icon="chevron-right" tooltip="Go forward" disabled />
          <Button variant="ghost" size="md" icon="arrow-down-wide-narrow" tooltip="Sorted by last active" />
          <Button variant="ghost" size="lg" icon="panel-left" tooltip="Toggle threads" keys="secondary-b" />
          <IconToggle icon="whole-word" on tooltip="Match whole words" />
          <IconToggle icon="regex" on={false} tooltip="Use regular expression" />
          <Button variant="ghost" size="lg" icon="message" round selected tooltip="Threads" />
        </Row>
      </Section>

      <Section title="Controls">
        <Row label="Switch">
          <Switch checked={on} onChange={setOn} aria-label="Indent guides" />
          <Switch checked={!on} onChange={(v) => setOn(!v)} size="sm" label="Small" />
          <Switch checked={false} onChange={() => {}} disabled label="Disabled" />
        </Row>
        <Row label="Checkbox">
          <Checkbox checked={check} onChange={setCheck} label="Stage all" />
          <Checkbox checked="mixed" onChange={() => {}} label="Some" />
          <Checkbox checked={false} onChange={() => {}} label="None" />
        </Row>
        <Row label="Segmented">
          <Segmented
            value={mode}
            onChange={setMode}
            segments={[
              { value: "chat", label: "Chat", icon: "message" },
              { value: "code", label: "Code", icon: "file-code" },
              { value: "split", icon: "columns", title: "Side by side" },
            ]}
          />
        </Row>
        <Row label="Effort">
          <div className="effort">
            <div className="effort-head">
              <span className="effort-glyph">
                <Icon name="gauge" size={12} />
              </span>
              <div className="effort-name">
                <span>{EFFORT[effort]}</span>
                <span className="effort-model">
                  Opus 4.5 <Icon name="chevron-right" size={11} />
                </span>
              </div>
              <Button variant="ghost" size="xs" icon="rotate-ccw" iconSize={12} tooltip="Back to the default" />
            </div>
            <Slider stops={EFFORT.length} value={effort} onChange={setEffort} names={EFFORT} aria-label="Effort" />
          </div>
        </Row>
        <Row label="Inputs">
          <TextInput placeholder="Branch name" value={text} onChange={(e) => setText(e.target.value)} />
          <TextInput size="md" mono defaultValue="feature/tauri-port" />
        </Row>
        <Row label="Search">
          <SearchInput value={search} onChange={setSearch} placeholder="Search threads…" />
          <SearchInput value="" onChange={() => {}} placeholder="Search…" size="md" />
        </Row>
        <Row label="Select">
          <Select
            value={font}
            onChange={setFont}
            search="Search fonts…"
            options={[
              { value: "menlo", label: "Menlo", font: "Menlo" },
              { value: "sf", label: "SF Mono", font: "SF Mono" },
              { value: "courier", label: "Courier New", font: "Courier New" },
              { value: "jetbrains", label: "JetBrains Mono", detail: "not installed" },
            ]}
          />
          <Select value={null} onChange={() => {}} options={[{ value: "a", label: "A" }]} placeholder="Pick one" />
        </Row>
        <Row label="Menus">
          <MenuButton entries={entries} search="Search…" width={280} icon="ellipsis" variant="ghost" tooltip="More" />
          <MenuButton entries={entries} width={260} variant="outline" icon="external-link" align="end">
            Open with
          </MenuButton>
        </Row>
      </Section>

      <Section title="Chips">
        <Row>
          <CountBadge count={4} />
          <CountBadge count={128} />
          <Pill>main</Pill>
          <Pill color="var(--green)" background="var(--green-tint)">
            new
          </Pill>
          <Pill color="var(--amber)" background="var(--amber-tint)">
            modified
          </Pill>
          <Pill color="var(--red)" background="var(--red-tint)">
            conflict
          </Pill>
          <Pill color="var(--blue)" background="var(--blue-tint)">
            PR #12
          </Pill>
        </Row>
        <Row>
          <BranchChip name="main" />
          <BranchChip name="blackmann/feature-with-a-really-long-name-ending-in-tauri-port" />
          <Stat adds={22} dels={3} />
          <Stat adds={5} dels={0} />
          <Divider />
          <Kbd keys="secondary-shift-o" />
          <Kbd keys="secondary-k" caps />
        </Row>
        <Row>
          <Spinner />
          <Spinner size={14} color="var(--blue)" />
          <Pulse />
          <Pulse color="var(--blue)" />
          <Pulse>
            <span className="rail-count">2</span>
          </Pulse>
          <Pulse active={false} />
        </Row>
      </Section>

      <Section title="Menu">
        <div className="menu-pair">
          <Menu entries={entries} search="Search…" width={280} onClose={() => {}} autoFocus={false} />
          <Menu
            entries={[
              { label: "Last active", checked: true },
              { label: "Created" },
              "separator",
              { label: "Archive all", icon: "archive" },
            ]}
            width={180}
            onClose={() => {}}
            autoFocus={false}
          />
        </div>
      </Section>

      <Section title="Tooltip, toast, dialog">
        <Row>
          <div className="tooltip" style={{ position: "static", animation: "none" }}>
            <span className="tooltip-text">Toggle threads</span>
            <span className="tooltip-keys">⌘ B</span>
          </div>
          <div className="tooltip" style={{ position: "static", animation: "none" }}>
            <span className="tooltip-text">Stop · esc</span>
          </div>
        </Row>
        <ToastCard title="Pushed to origin/feature" detail="3 commits, 12 files" tone="done" actions={[{ label: "Create pull request", onSelect: () => {} }]} onClose={() => {}} />
        <ToastCard title="Couldn't pull" detail="Your local changes to the following files would be overwritten by merge: src/workspace/toast.rs src/main.rs" tone="failed" actions={[{ label: "View output", onSelect: () => {} }]} onClose={() => {}} />
        <div className="dialog" style={{ width: 340 }}>
          <h2 className="dialog-title">Save changes to “main.rs”?</h2>
          <p className="dialog-detail">Your changes will be lost if you don't save them.</p>
          <div className="dialog-actions">
            <div className="dialog-aside">
              <Button size="lg">Don't Save</Button>
            </div>
            <Button size="lg">Cancel</Button>
            <Button size="lg" variant="primary">
              Save
            </Button>
          </div>
        </div>
      </Section>

      <Section title="Panels">
        <div className="panel-demo">
          <div className="panel-side" style={{ width }}>
            <SectionHeading title="Files" count={4}>
              <Button variant="ghost" size="xs" icon="folder-plus" tooltip="New folder" />
            </SectionHeading>
            <ScrollArea className="panel-list">
              {FILES.map((file) => (
                <div key={file} className="panel-row">
                  <FileIcon path={file} />
                  <Line text={file.split("/").pop()!} detail={file.includes("/") ? "src/workspace" : "vendor/gpui-component/crates"} />
                  <Stat adds={file.length % 7} dels={file.length % 3} />
                </div>
              ))}
            </ScrollArea>
            <Resizer label="Resize files" edge="right" size={width} min={160} max={320} onResize={setWidth} onReset={() => setWidth(220)} />
          </div>
          <div className="panel-main">
            <Card className="panel-card">
              <SectionHeading title="Plan · 5 of 5 done" />
              <div className="panel-row">
                <Icon name="circle-check" style={{ color: "var(--green)" }} />
                <Line text="Vendor gpui-component 0.5.0 via [patch.crates-io]" />
              </div>
            </Card>
            <EmptyState icon="message" title="No threads yet" detail="Start one from the composer, or pick a project from the rail.">
              <Button variant="primary" icon="compose">
                New thread
              </Button>
            </EmptyState>
          </div>
        </div>
      </Section>
    </div>
  );
}
