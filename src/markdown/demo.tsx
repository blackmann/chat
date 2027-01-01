// The Markdown renderer on its own, at #markdown: everything it draws, a
// streaming simulation, and a 50k-character stress test. `?theme=dark` or
// `?theme=light` pins the scheme.
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Segmented } from "../ui";
import { Markdown } from "./markdown";
import type { ChipPreview } from "./markdown";
import type { Chip, LinkTarget } from "./links";

const comment = encodeURIComponent(JSON.stringify({ about: "Text is split into top-level blocks and each is remembered by its source", text: "Does this survive an edit in the middle of the message?" })).replace(/%20/g, " ");

const SAMPLE = `---
title: front matter is hidden
---
# Markdown renderer

A paragraph with **bold**, *italic*, ~~struck~~, \`inline code\`, a [web link](https://tauri.app) and a footnote[^1].
User messages use hard breaks:
this line follows a single newline.

## Links into the app

- Files: src/markdown/markdown.tsx, \`src/ui/icon.tsx:12\`, [a range](src/main.tsx#L3-L9), [with column](src/theme.css:12:3), ~/Downloads/shot.png, [file url](file:///tmp/a%20b.txt)
- A thread: [old name](chat://thread/376) and a gone one: [Deleted work](chat://thread/9)
- A canvas: [Recipes](chat://canvas/recipes)
- Chips: [markdown.tsx](<chip:app-icons/file-code.svg|@src/markdown/markdown.tsx>) [Comment](<chip:app-icons/message.svg|comment:${comment}>) [the folder](<chip:app-icons/folder-tree.svg|@src/ui>)
- Not paths: and/or, km/h, 1.2/3.4, Cargo.toml

### Tasks

- [x] GFM paragraphs, headings and lists
- [x] Tables, quotes and rules
- [ ] Something still to do

1. First
2. Second
   - nested bullet
   - another
3. Third

> A quote, in the muted colour,
> over two lines.

---

| Prop | Type | Notes |
|:-----|:----:|------:|
| \`text\` | string | required |
| \`streaming\` | boolean | last code block catches up at ~7 Hz |
| \`onLink\` | function | every click, with a parsed target |

\`\`\`tsx
import { Markdown } from "./markdown";

// A comment, a string and a number.
export function Message({ text }: { text: string }) {
  const answer = 42;
  return <Markdown text={text} onLink={(href) => console.log(href, answer)} />;
}
\`\`\`

\`\`\`rust
fn main() {
    let names = vec!["a", "b"];
    for n in &names { println!("{n}"); }
}
\`\`\`

\`\`\`mermaid
flowchart LR
  A[Text] --> B{Fence closed?}
  B -->|yes| C[Diagram]
  B -->|no| D[Code]
\`\`\`

\`\`\`mermaid
this is not a diagram
\`\`\`

<details>
<summary>Raw HTML shows as its text</summary>
The tags are gone.
</details>

<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>

![a remote picture](https://upload.wikimedia.org/wikipedia/commons/thumb/4/47/PNG_transparency_demonstration_1.png/280px-PNG_transparency_demonstration_1.png)

[^1]: Footnote definitions are hidden.
`;

const TITLES: Record<number, string> = { 376: "iOS typing" };
const EXISTING = /^(src\/|~\/Downloads|\/tmp\/)/;

function stress(): string {
  const parts: string[] = [];
  for (let i = 0; parts.join("\n\n").length < 50_000; i++) {
    parts.push(
      i % 5 === 4
        ? "```ts\n" + Array.from({ length: 12 }, (_, n) => `const value${n} = compute(${n}, "item ${i}"); // step ${n}`).join("\n") + "\n```"
        : `Paragraph ${i} mentions src/markdown/parse.ts:${i + 1} and **bold ${i}** text with \`code ${i}\` and a [link](https://example.com/${i}). ` +
            "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
    );
  }
  return parts.join("\n\n");
}

export function MarkdownDemo() {
  const pinned = new URLSearchParams(location.search).get("theme");
  const [theme, setTheme] = useState<string>(pinned === "dark" || pinned === "light" ? pinned : "system");
  const [text, setText] = useState(SAMPLE);
  const [streaming, setStreaming] = useState(false);
  const [last, setLast] = useState<string>("Click a link");
  const [timing, setTiming] = useState("");
  const timer = useRef(0);

  useEffect(() => {
    if (theme === "system") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => () => window.clearInterval(timer.current), []);

  const stream = (source: string, perTick: number) => {
    window.clearInterval(timer.current);
    let at = 0;
    setStreaming(true);
    setText("");
    const started = performance.now();
    let ticks = 0;
    // 30 updates a second, as an agent's text arrives.
    timer.current = window.setInterval(() => {
      at = Math.min(source.length, at + perTick);
      ticks++;
      setText(source.slice(0, at));
      if (at >= source.length) {
        window.clearInterval(timer.current);
        setStreaming(false);
        setTiming(`${ticks} updates in ${Math.round(performance.now() - started)} ms`);
      }
    }, 1000 / 30);
  };

  const onLink = useCallback((href: string, _event: unknown, target: LinkTarget) => setLast(`${href} → ${JSON.stringify(target)}`), []);
  const resolvePath = useCallback((p: string) => EXISTING.test(p), []);
  const threadTitle = useCallback((id: number) => TITLES[id], []);
  const canvas = useCallback((folder: string) => (folder === "recipes" ? { name: "Recipe app", icon: "smartphone" } : null), []);
  const chipPreview = useCallback((chip: Chip): ChipPreview | undefined => {
    if (chip.reference.startsWith("@src/markdown")) return { kind: "comment", about: chip.reference.slice(1), text: "A preview the app supplied for this chip." };
    return undefined;
  }, []);

  const measure = () => {
    const big = stress();
    const started = performance.now();
    setText(big);
    requestAnimationFrame(() => setTiming(`${big.length.toLocaleString()} chars drawn in ${Math.round(performance.now() - started)} ms`));
  };

  return (
    <div style={{ height: "100vh", overflow: "auto", background: "var(--background)" }}>
      <div style={{ maxWidth: 760, margin: "0 auto", padding: "24px 28px 80px", display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <Segmented
            value={theme}
            onChange={setTheme}
            segments={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
          <Button onClick={() => stream(SAMPLE, 24)}>Stream sample</Button>
          <Button onClick={() => stream(stress(), 400)}>Stream 50k</Button>
          <Button onClick={measure}>Draw 50k</Button>
          <Button onClick={() => (window.clearInterval(timer.current), setStreaming(false), setText(SAMPLE))}>Reset</Button>
          <span style={{ color: "var(--muted)", fontSize: "var(--ui-12)" }}>{streaming ? "streaming…" : timing}</span>
        </div>
        <div style={{ color: "var(--muted)", fontSize: "var(--ui-12)", fontFamily: "var(--mono-font)", overflowWrap: "anywhere" }}>{last}</div>
        <Markdown
          text={text}
          streaming={streaming}
          onLink={onLink}
          resolvePath={resolvePath}
          threadTitle={threadTitle}
          canvas={canvas}
          chipPreview={chipPreview}
          homeDir="/Users/me"
        />
      </div>
    </div>
  );
}
