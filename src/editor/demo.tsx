import { useMemo, useRef, useState } from "react";
import { Button, Overlays, Pill, Segmented, Switch, toast } from "../ui";
import "../ui/ui.css";
import { CodeBlock } from "./highlight";
import { CodeEditor, type CodeEditorHandle } from "./code-editor";
import { DiffView } from "./diff-view";
import { ImageDiff } from "./image-diff";
import { PaneHeader } from "./pane-header";
import { occurrences } from "./text";
import type { BlameEntry, Position, SymbolHighlight } from "./types";

/*
 * The editor components with made-up data and fake language servers, for
 * checking the look and the clicks against the GPUI app. Open with #editor.
 */

const HEAD = `//! The frame around a thread: title bar, project rail, thread list, tab strip
//! and status bar.
use super::ui::*;
use super::*;
use crate::icons::Glyph;
use std::time::Duration;

/// Threads with no activity for this long are stale.
const STALE_THREAD: Duration = Duration::from_secs(60 * 60 * 24 * 7);

/// The thread list's groups, by when a thread last moved.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Day {
    Today,
    Yesterday,
    Older,
}

impl Day {
    fn title(self) -> &'static str {
        match self {
            Day::Today => "Today",
            Day::Yesterday => "Yesterday",
            Day::Older => "Older",
        }
    }
}

fn group(age: u64) -> Day {
    let mut day = Day::Older;
    if age < 86_400 {
        day = Day::Today;
    } else if age < 2 * 86_400 {
        day = Day::Yesterday;
    }
    day
}
`;

const NOW = HEAD.replace("use std::time::Duration;\n", "use std::time::{Duration, Instant};\nuse gpui::{Animation, AnimationExt};\n")
  .replace("/// Threads with no activity for this long are stale.\n", "")
  .replace('            Day::Older => "Older",', '            Day::Older => "Earlier",')
  .concat("\n/// How long ago a thread moved, for its row.\nfn age(at: Instant) -> u64 {\n\tat.elapsed().as_secs()\n}\n");

const AUTHORS = ["De-Great Yartey", "Ada Lovelace", "Grace Hopper"];
const now = Math.floor(Date.now() / 1000);

function fakeBlame(line: number): BlameEntry | null {
  if (line > NOW.split("\n").length) return null;
  if (line === 7 || line === 8) return { sha: "", author: "You", time: now, summary: "", committed: false };
  const n = line % 3;
  return {
    sha: ["a1b2c3d4e5f60718293a4b5c6d7e8f9012345678", "f08ffc2c0ffee1234567890abcdef1234567890a", "3c2fb3a9988776655443322110ffeeddccbbaa99"][n],
    author: AUTHORS[n],
    time: now - [11 * 86400, 3 * 3600, 40 * 86400][n],
    summary: ["feat(workspace): list all open tabs and keep new threads on top", "feat(usage): split the weekly bar into rounded pieces", "Carry the thread list over from Gitflow"][n],
    committed: true,
  };
}

// A language server, faked: every word is defined, uses are text matches, and `x =` writes.
const fakeServer = (text: () => string) => ({
  highlights: async (pos: Position): Promise<SymbolHighlight[]> => {
    await new Promise((r) => setTimeout(r, 120));
    const lines = text().split("\n");
    const line = lines[pos.line];
    const word = /^[\w$]+/.exec(line.slice(pos.character))?.[0];
    if (!word) return [];
    return lines.flatMap((l, n) =>
      occurrences(l, word).map((o) => ({ from: { line: n, character: o.from }, to: { line: n, character: o.to }, write: /^\s*=(?![=>])/.test(l.slice(o.to)) })),
    );
  },
  definition: async (pos: Position) => {
    const line = text().split("\n")[pos.line] ?? "";
    return /^[A-Za-z_]/.test(line.slice(pos.character));
  },
  hover: async (pos: Position) => {
    const line = text().split("\n")[pos.line] ?? "";
    const word = /^[\w$]+/.exec(line.slice(pos.character))?.[0];
    if (!word || /^\d/.test(word)) return null;
    return `\`\`\`rust\nchat::workspace::chrome\n\`\`\`\n\n\`\`\`rust\npub struct ${word} {\n    style: StyleRefinement,\n    content: TooltipContext,\n    key_binding: Option<Kbd>,\n}\n\`\`\`\n\n---\n\nA **${word}** element that can display text or custom content, with optional \`key_binding\` information.`;
  },
});

const PIXEL_RED = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" rx="12" fill="#e06c75"/><circle cx="80" cy="60" r="30" fill="#fff"/></svg>');
const PIXEL_GREEN = "data:image/svg+xml;utf8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" rx="12" fill="#98c379"/><rect x="50" y="30" width="60" height="60" fill="#fff"/></svg>');

const SAMPLES: [string, string][] = [
  ["ts", "export function greet(name: string): string {\n  // Say hello.\n  return `Hello, ${name}!`;\n}"],
  ["python", "def twice(x: int) -> int:\n    \"\"\"Doubles a number.\"\"\"\n    return x * 2  # simple"],
  ["main.tf", 'resource "aws_instance" "web" {\n  ami   = var.ami # pinned\n  tags  = { Name = "web-${local.env}" }\n  count = length(var.zones)\n}'],
  ["schema.prisma", 'model User {\n  id    Int    @id @default(autoincrement())\n  email String @unique @db.VarChar(255) // login\n  role  Role?  @default(USER)\n  @@map("users")\n}'],
  ["json", '{ "name": "chat", "version": "0.1.0", "private": true, "count": 3 }'],
  ["Makefile", "build: deps\n\tcargo build --release # fast\n\nCC ?= clang\n"],
];

type Page = "editor" | "diff" | "image" | "blocks";

export function EditorDemo() {
  const [page, setPage] = useState<Page>((new URLSearchParams(location.search).get("page") as Page) ?? "editor");
  const [theme, setTheme] = useState<"system" | "light" | "dark">((new URLSearchParams(location.search).get("theme") as "light" | "dark") ?? "system");
  const [wrap, setWrap] = useState(false);
  const [guides, setGuides] = useState(true);
  const [showBlame, setShowBlame] = useState(true);
  const [stacked, setStacked] = useState(false);
  const [text, setText] = useState(NOW);
  const [saved, setSaved] = useState(NOW);
  const [log, setLog] = useState<string[]>([]);
  const editor = useRef<CodeEditorHandle>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const server = useMemo(() => fakeServer(() => textRef.current), []);
  const note = (line: string) => setLog((l) => [line, ...l].slice(0, 8));

  if (theme === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;

  const dirty = text !== saved;
  return (
    <div className="editor-demo">
      <div className="editor-demo-bar">
        <Segmented
          value={page}
          onChange={setPage}
          segments={[
            { value: "editor", label: "Editor" },
            { value: "diff", label: "Diff" },
            { value: "image", label: "Image diff" },
            { value: "blocks", label: "Code blocks" },
          ]}
        />
        <Segmented value={theme} onChange={setTheme} segments={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
        <Switch size="sm" checked={wrap} onChange={setWrap} label="Wrap" />
        <Switch size="sm" checked={guides} onChange={setGuides} label="Guides" />
        <Switch size="sm" checked={showBlame} onChange={setShowBlame} label="Blame" />
        <Button size="sm" onClick={() => editor.current?.revealLines({ from: 20, to: 24 })}>
          Jump to 20–24
        </Button>
        <span className="editor-demo-log">{log[0] ?? ""}</span>
      </div>
      <div className="editor-demo-body">
        {page === "editor" && (
          <div className="editor-demo-pane">
            <PaneHeader icon="file-code" path="src/workspace/chrome.rs">
              {dirty && (
                <span className="editor-demo-unsaved">
                  <i /> Unsaved
                </span>
              )}
              <span className="editor-demo-label">rust-analyzer</span>
              <span className="editor-demo-label">{text.split("\n").length} lines</span>
            </PaneHeader>
            <CodeEditor
              ref={editor}
              path="src/workspace/chrome.rs"
              value={text}
              onChange={setText}
              onSave={() => {
                setSaved(text);
                note("Saved");
              }}
              onBlur={() => note("Blur")}
              wrap={wrap}
              guides={guides}
              gitBase={HEAD}
              blame={fakeBlame}
              showBlame={showBlame}
              dirty={dirty}
              onOpenCommit={(sha) => note(`Open in graph ${sha.slice(0, 7)}`)}
              onPickLines={(lines) => note(lines ? `Picked ${lines.from}–${lines.to}` : "Picked none")}
              onAddPicked={(lines) => toast({ title: `Comment on lines ${lines.from}–${lines.to}` })}
              onComment={(s) => toast({ title: `Comment on ${s.lines.from}–${s.lines.to}`, detail: s.text.slice(0, 60) })}
              onCopyLink={(lines) => note(`Copy link ${lines.from}–${lines.to}`)}
              onCopyPermalink={(lines) => note(`Copy permalink ${lines.from}–${lines.to}`)}
              onDefinition={(pos) => note(`Definition at ${pos.line + 1}:${pos.character + 1}`)}
              onReferences={(pos) => note(`References at ${pos.line + 1}:${pos.character + 1}`)}
              {...server}
            />
          </div>
        )}
        {page === "diff" && (
          <div className="editor-demo-split">
            <DiffView
              path="src/workspace/chrome.rs"
              old={HEAD}
              new={NOW}
              header
              blame={(_, line) => fakeBlame(line)}
              showBlame={showBlame}
              onPickLines={(pick) => note(pick ? `Picked rows ${pick.lines.from}–${pick.lines.to} (${pick.span?.from}–${pick.span?.to})` : "Picked none")}
              onAddPicked={(pick) => toast({ title: "Add diff lines", detail: pick.text.slice(0, 80) })}
            />
            <div className="editor-demo-states">
              <DiffView path="notes/new.md" old={null} new={"# New\n\nA file that didn't exist.\n"} header />
              <DiffView path="logo.png" state={{ kind: "binary" }} header />
              <DiffView path="data.json" state={{ kind: "large" }} />
              <DiffView path="x.rs" state={{ kind: "error", message: "fatal: bad revision 'HEAD'" }} />
            </div>
          </div>
        )}
        {page === "image" && (
          <div className="editor-demo-pane">
            <div className="editor-demo-bar">
              <Switch size="sm" checked={stacked} onChange={setStacked} label="Stacked" />
            </div>
            <ImageDiff old={{ src: PIXEL_RED, bytes: 2300 }} new={{ src: PIXEL_GREEN, bytes: 181_000 }} stacked={stacked} />
          </div>
        )}
        {page === "blocks" && (
          <div className="editor-demo-blocks">
            {SAMPLES.map(([lang, code]) => (
              <div key={lang}>
                <Pill>{lang}</Pill>
                <CodeBlock code={code} lang={lang} />
              </div>
            ))}
          </div>
        )}
      </div>
      <style>{DEMO_CSS}</style>
      <Overlays />
    </div>
  );
}

const DEMO_CSS = `
.editor-demo { height: 100vh; display: flex; flex-direction: column; background: var(--chrome); }
.editor-demo-bar { flex-shrink: 0; display: flex; align-items: center; gap: 12px; padding: 8px 12px; border-bottom: 1px solid var(--border); }
.editor-demo-log { margin-left: auto; color: var(--muted); font-size: var(--ui-12); font-family: var(--mono-font); }
.editor-demo-body { flex: 1; min-height: 0; display: flex; padding: 8px; }
.editor-demo-pane, .editor-demo-split { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--background); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
.editor-demo-split { flex-direction: row; }
.editor-demo-split > .diff-view { flex: 2; min-width: 0; border-right: 1px solid var(--border); }
.editor-demo-states { flex: 1; min-width: 0; display: grid; grid-template-rows: repeat(4, 1fr); }
.editor-demo-states > .diff-view { border-bottom: 1px solid var(--border); min-height: 0; }
.editor-demo-blocks { flex: 1; overflow: auto; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; align-content: start; padding: 8px; }
.editor-demo-blocks > div { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.editor-demo-blocks .code-block { width: 100%; }
.editor-demo-label { color: var(--muted); font-size: var(--ui-12); }
.editor-demo-unsaved { display: inline-flex; align-items: center; gap: 5px; color: var(--muted); font-size: var(--ui-12); }
.editor-demo-unsaved i { width: 7px; height: 7px; border-radius: 50%; background: var(--amber); }
`;
