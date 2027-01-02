// What agents (and people) write, drawn as md.rs drew it: GitHub-flavoured
// Markdown in the app's type, code in colour with a copy button, Mermaid
// diagrams, pictures, composer chips and links into the app.
//
// Text is split into top-level blocks and each block's drawing is remembered
// by its source, so a message growing at the end only draws its last block
// again. See README-style notes in `offsets.ts` for the data attributes.
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Token, Tokens } from "marked";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { GLYPHS, Icon, overlayRoot, place, useCover, type IconName } from "../ui";
import { escapeHtml, highlightHtml, languageFor, loadLanguage } from "./highlight";
import { isImage, parseChip, parseLink, pathSpans, spacedPath, type Chip, type Comment, type LinkTarget } from "./links";
import { diagramColors, isMermaid, onSchemeChange, renderDiagram } from "./mermaid";
import { columnWidths, decodeEntities, htmlAlign, htmlImages, parse, stripTags, type Block, type Parsed, type Sizing } from "./parse";
import "./markdown.css";

/** What a hovered chip shows. */
export type ChipPreview =
  | { kind: "image"; src: string; note?: string }
  | { kind: "comment"; about: string; text: string };

/** A canvas as a `chat://canvas/<folder>` chip shows it. */
export interface CanvasInfo {
  name: string;
  /** A glyph name from `src/ui`; a laptop without one. */
  icon?: string;
}

export interface MarkdownProps {
  text: string;
  /** More is still coming: the last code block's colours catch up a few times a second rather than on every update. */
  streaming?: boolean;
  /** Single newlines as line breaks, as messages read. Defaults to on, or off with a `baseDir` (a file). */
  hardBreaks?: boolean;
  /**
   * Every click on a link, with what it points at. Without it, only web and
   * mail links open (in the browser).
   */
  onLink?: (href: string, event: ReactMouseEvent, target: LinkTarget) => void;
  /**
   * Whether a path written in the text names a file or folder that exists,
   * so it becomes a link. Sync or async; results are remembered per function.
   * Without it, bare paths are linked whenever `onLink` is given, as md.rs did.
   */
  resolvePath?: (candidate: string) => boolean | Promise<boolean>;
  /** What a hovered chip shows. Return undefined for the default (its comment or picture). */
  chipPreview?: (chip: Chip) => ChipPreview | null | undefined | Promise<ChipPreview | null | undefined>;
  /** A thread's title now, for `chat://thread/<id>` chips; null or undefined when it's gone (struck through). */
  threadTitle?: (id: number) => string | null | undefined;
  /** A canvas by its folder, for `chat://canvas/<folder>` chips; null or undefined when it's gone. */
  canvas?: (folder: string) => CanvasInfo | null | undefined;
  /** The Markdown file's folder: relative pictures are found from it, and laid out as GitHub does. */
  baseDir?: string;
  /** Where `~/` paths start. */
  homeDir?: string;
  /**
   * Blocks are redrawn only when their source changes. Change this when what
   * the lookups above return changes (a thread renamed, a file created).
   */
  revision?: unknown;
  className?: string;
  style?: CSSProperties;
}

/** What every block draws with: the latest props, read when drawing or clicked. */
interface Ctx {
  props: () => MarkdownProps;
  breaks: boolean;
  page: boolean;
}

export function Markdown(props: MarkdownProps) {
  const { text, baseDir, className = "", style, revision } = props;
  const breaks = props.hardBreaks ?? !baseDir;
  const latest = useRef(props);
  latest.current = props;
  const ctx = useMemo<Ctx>(() => ({ props: () => latest.current, breaks, page: !!baseDir }), [breaks, baseDir]);
  const parsed = useParsed(text, breaks);
  // A new lookup function means new answers: redraw, as with `revision`.
  const lookups = useLookupKey(props);
  return (
    <div className={`md selectable ${baseDir ? "md-page" : ""} ${className}`} style={style} data-md="">
      {parsed.blocks.map((block) => (
        <BlockView key={block.index} block={block} ctx={ctx} revision={revision} lookups={lookups} streaming={!!props.streaming} />
      ))}
    </div>
  );
}

/** A number that changes whenever a render-affecting lookup prop is a new function. */
function useLookupKey({ resolvePath, threadTitle, canvas }: MarkdownProps): number {
  const seen = useRef<{ fns: unknown[]; n: number }>({ fns: [], n: 0 });
  const fns = [resolvePath, threadTitle, canvas];
  if (fns.some((f, i) => f !== seen.current.fns[i])) seen.current = { fns, n: seen.current.n + 1 };
  return seen.current.n;
}

/**
 * The text's blocks, lexed again only from the last block on when the text
 * has only grown (as it does while streaming): earlier blocks are finished.
 */
function useParsed(text: string, breaks: boolean): Parsed {
  const last = useRef<{ text: string; breaks: boolean; parsed: Parsed } | null>(null);
  const prev = last.current;
  if (prev && prev.text === text && prev.breaks === breaks) return prev.parsed;
  let parsed: Parsed | null = null;
  if (prev && prev.breaks === breaks && text.startsWith(prev.text) && prev.parsed.blocks.length > 1 && !/^\s{0,3}\[[^\]]+\]:/m.test(text)) {
    const next = parse(text, breaks);
    parsed = reuse(prev.parsed, next);
  }
  parsed ??= parse(text, breaks);
  last.current = { text, breaks, parsed };
  return parsed;
}

/** `next`'s blocks, with `prev`'s objects kept where a block is unchanged, so memoised blocks skip. */
function reuse(prev: Parsed, next: Parsed): Parsed {
  const blocks = next.blocks.map((b, i) => {
    const old = prev.blocks[i];
    return old && old.start === b.start && old.token.raw === b.token.raw && old.open === b.open ? old : b;
  });
  return { source: next.source, blocks };
}

interface BlockProps {
  block: Block;
  ctx: Ctx;
  revision: unknown;
  lookups: number;
  streaming: boolean;
}

/** One top-level block, drawn again only when its source (or what it looks up) changes. */
const BlockView = memo(
  function BlockView({ block, ctx, streaming }: BlockProps) {
    const attrs = { "data-md-block": block.index, "data-md-start": block.start, "data-md-end": block.end };
    return <>{drawBlock(block.token, ctx, attrs, { open: !!block.open, streaming })}</>;
  },
  (a, b) =>
    a.block.token.raw === b.block.token.raw &&
    a.block.start === b.block.start &&
    a.block.index === b.block.index &&
    a.block.open === b.block.open &&
    a.ctx === b.ctx &&
    a.revision === b.revision &&
    a.lookups === b.lookups &&
    (!b.block.open || a.streaming === b.streaming),
);

type Attrs = Record<string, string | number>;

function drawBlocks(tokens: Token[] | undefined, ctx: Ctx): ReactNode[] {
  return (tokens ?? []).map((token, key) => <Fragment key={key}>{drawBlock(token, ctx, {}, { open: false, streaming: false })}</Fragment>);
}

function drawBlock(token: Token, ctx: Ctx, attrs: Attrs, fence: { open: boolean; streaming: boolean }): ReactNode {
  switch (token.type) {
    case "space":
    case "def":
    case "footnoteDefinition":
      return null;
    case "paragraph":
      return <Paragraph tokens={(token as Tokens.Paragraph).tokens} ctx={ctx} attrs={attrs} />;
    case "text": {
      // A tight list item's text.
      const t = token as Tokens.Text;
      return <Paragraph tokens={t.tokens ?? [t]} ctx={ctx} attrs={attrs} />;
    }
    case "heading": {
      const h = token as Tokens.Heading;
      const Tag = `h${Math.min(6, h.depth)}` as "h1";
      return (
        <Tag className={`md-h md-h${Math.min(4, h.depth)}`} {...attrs}>
          <Inline tokens={h.tokens} ctx={ctx} />
        </Tag>
      );
    }
    case "code": {
      const c = token as Tokens.Code;
      const lang = (c.lang ?? "").trim();
      if (!fence.open && isMermaid(lang)) return <Diagram code={c.text} attrs={attrs} />;
      return <CodeBlock code={c.text} lang={lang} live={fence.open && fence.streaming} attrs={attrs} />;
    }
    case "blockquote":
      return (
        <blockquote className="md-quote" {...attrs}>
          {drawBlocks((token as Tokens.Blockquote).tokens, ctx)}
        </blockquote>
      );
    case "hr":
      return <hr className="md-hr" {...attrs} />;
    case "list":
      return <List list={token as Tokens.List} ctx={ctx} attrs={attrs} />;
    case "table":
      return <Table table={token as Tokens.Table} ctx={ctx} attrs={attrs} />;
    case "html":
      return <HtmlBlock html={(token as Tokens.HTML).text} ctx={ctx} attrs={attrs} />;
    default: {
      const inner = (token as Tokens.Generic).tokens;
      return inner ? (
        <div className="md-p" {...attrs}>
          <Inline tokens={inner} ctx={ctx} />
        </div>
      ) : null;
    }
  }
}

// ---------------------------------------------------------------------------
// Inline text.

/** A picture pulled out of a paragraph, drawn below its text as md.rs did. */
interface Figure {
  url: string;
  alt: string;
  sizing: Sizing;
}

/** Whether a paragraph's tokens hold pictures that can be drawn. */
function figuresIn(tokens: Token[] | undefined, ctx: Ctx, out: Figure[] = []): Figure[] {
  for (const t of tokens ?? []) {
    if (t.type === "image") {
      const i = t as Tokens.Image;
      if (pictureSource(i.href, ctx.props())) out.push({ url: i.href, alt: decodeEntities(i.text), sizing: {} });
    } else if (t.type === "html") {
      for (const img of htmlImages((t as Tokens.HTML).text)) if (pictureSource(img.src, ctx.props())) out.push({ url: img.src, alt: img.alt, sizing: img.sizing });
    } else if ("tokens" in t && t.tokens && t.type !== "link") figuresIn(t.tokens, ctx, out);
  }
  return out;
}

function Paragraph({ tokens, ctx, attrs, align }: { tokens: Token[] | undefined; ctx: Ctx; attrs: Attrs; align?: "left" | "center" | "right" }) {
  const figures = figuresIn(tokens, ctx);
  if (!figures.length) {
    return (
      <p className="md-p" {...attrs}>
        <Inline tokens={tokens} ctx={ctx} />
      </p>
    );
  }
  const text = <Inline tokens={tokens} ctx={ctx} />;
  const hasText = plainText(tokens).trim().length > 0;
  return (
    <div className="md-figured" {...attrs} style={align ? { textAlign: align } : undefined}>
      {hasText && <p className="md-p">{text}</p>}
      <Figures figures={figures} ctx={ctx} align={align} />
    </div>
  );
}

function plainText(tokens: Token[] | undefined): string {
  return (tokens ?? [])
    .map((t) => (t.type === "image" || t.type === "html" ? "" : "tokens" in t && t.tokens ? plainText(t.tokens) : "text" in t ? String(t.text) : ""))
    .join("");
}

function Inline({ tokens, ctx, bold }: { tokens: Token[] | undefined; ctx: Ctx; bold?: boolean }) {
  const nodes = (tokens ?? []).map((t, key) => <InlinePiece key={key} token={t} ctx={ctx} />);
  return bold ? <strong>{nodes}</strong> : <>{nodes}</>;
}

function InlinePiece({ token, ctx }: { token: Token; ctx: Ctx }): ReactNode {
  switch (token.type) {
    case "text":
    case "escape": {
      const t = token as Tokens.Text;
      if (t.tokens) return <Inline tokens={t.tokens} ctx={ctx} />;
      return <Prose text={decodeEntities(t.text)} ctx={ctx} />;
    }
    case "strong":
      return (
        <strong>
          <Inline tokens={(token as Tokens.Strong).tokens} ctx={ctx} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inline tokens={(token as Tokens.Em).tokens} ctx={ctx} />
        </em>
      );
    case "del":
      return (
        <del>
          <Inline tokens={(token as Tokens.Del).tokens} ctx={ctx} />
        </del>
      );
    case "br":
      return <br />;
    case "codespan": {
      const code = (token as Tokens.Codespan).text;
      const spaced = spacedPath(code);
      if (spaced && autolinking(ctx))
        return (
          <PathLink path={spaced} ctx={ctx}>
            <code className="md-code">{code}</code>
          </PathLink>
        );
      return (
        <code className="md-code">
          <Prose text={code} ctx={ctx} />
        </code>
      );
    }
    case "link":
      return <Link link={token as Tokens.Link} ctx={ctx} />;
    case "image": {
      const i = token as Tokens.Image;
      if (/^data:image\//i.test(i.href)) return <InlineImage src={i.href} alt={decodeEntities(i.text)} />;
      // Drawn below the text when it can be; otherwise its alt text links to it.
      if (pictureSource(i.href, ctx.props())) return null;
      return (
        <Anchor href={i.href} ctx={ctx}>
          [{decodeEntities(i.text) || "image"}]
        </Anchor>
      );
    }
    case "html":
      return /^<br\b/i.test((token as Tokens.HTML).text.trim()) ? <br /> : null;
    case "footnoteReference":
      return null;
    default:
      return <>{(token as Tokens.Generic).text ?? token.raw}</>;
  }
}

function autolinking(ctx: Ctx): boolean {
  const p = ctx.props();
  return !!(p.resolvePath || p.onLink);
}

/** Plain text, with the file paths in it linked when they exist. */
function Prose({ text, ctx }: { text: string; ctx: Ctx }): ReactNode {
  if (!autolinking(ctx) || !text.includes("/")) return text;
  const spans = pathSpans(text);
  if (!spans.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  spans.forEach(([from, to], i) => {
    if (from > at) out.push(text.slice(at, from));
    const path = text.slice(from, to);
    out.push(
      <PathLink key={i} path={path} ctx={ctx}>
        {path}
      </PathLink>,
    );
    at = to;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** What each `resolvePath` said, per function. */
const resolved = new WeakMap<object, Map<string, boolean | Promise<boolean>>>();

function useResolved(path: string, resolve: MarkdownProps["resolvePath"]): boolean {
  // A candidate's lines are no part of the file's name.
  const bare = path.replace(/(:[\d-]+){1,2}$/, "");
  let cache: Map<string, boolean | Promise<boolean>> | undefined;
  let answer: boolean | Promise<boolean> | undefined;
  if (resolve) {
    cache = resolved.get(resolve);
    if (!cache) resolved.set(resolve, (cache = new Map()));
    answer = cache.get(bare);
    if (answer === undefined) {
      try {
        answer = resolve(bare);
      } catch {
        answer = false;
      }
      if (answer instanceof Promise) {
        const asked = answer;
        answer = asked.then(
          (yes) => (cache!.set(bare, !!yes), !!yes),
          () => (cache!.set(bare, false), false),
        );
      }
      cache.set(bare, answer);
    }
  }
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!(answer instanceof Promise)) return;
    let live = true;
    answer.then(() => live && redraw((n) => n + 1));
    return () => {
      live = false;
    };
  }, [answer]);
  return !resolve || answer === true;
}

function PathLink({ path, ctx, children }: { path: string; ctx: Ctx; children: ReactNode }) {
  const exists = useResolved(path, ctx.props().resolvePath);
  if (!exists) return <>{children}</>;
  return (
    <Anchor href={path} ctx={ctx}>
      {children}
    </Anchor>
  );
}

function follow(href: string, event: ReactMouseEvent, ctx: Ctx) {
  event.preventDefault();
  const { onLink, resolvePath } = ctx.props();
  const cache = resolvePath ? resolved.get(resolvePath) : undefined;
  const target = parseLink(href, cache ? (p) => cache.get(p) === true : undefined);
  if (onLink) return onLink(href, event, target);
  if (target.kind === "web") openExternal(href);
}

/** A web or mail link, in the browser. */
export function openExternal(url: string) {
  import("@tauri-apps/plugin-opener")
    .then((m) => m.openUrl(url))
    .catch(() => window.open(url, "_blank", "noopener"));
}

function Anchor({ href, ctx, children, className = "md-link" }: { href: string; ctx: Ctx; children: ReactNode; className?: string }) {
  return (
    <a className={className} href={href} onClick={(e) => follow(href, e, ctx)} draggable={false}>
      {children}
    </a>
  );
}

function Link({ link, ctx }: { link: Tokens.Link; ctx: Ctx }) {
  const href = link.href;
  const written = plainText(link.tokens).trim();
  const p = ctx.props();
  if (href.startsWith("chip:")) return <ChipView chip={parseChip(href)!} label={written} ctx={ctx} />;
  const target = parseLink(href);
  if (target.kind === "thread") {
    const title = p.threadTitle ? p.threadTitle(target.id) : written;
    const gone = title === null || title === undefined;
    const shown = gone ? written || `thread ${target.id}` : title.trim() || "Untitled thread";
    return <PlainChip glyph="message" label={shown} href={gone ? undefined : href} struck={gone} ctx={ctx} />;
  }
  if (target.kind === "canvas") {
    const known = p.canvas ? p.canvas(target.folder) : { name: written || target.folder };
    const shown = known?.name || written || target.folder;
    return <PlainChip glyph={known?.icon ?? "laptop"} label={shown} href={known ? href : undefined} ctx={ctx} />;
  }
  return (
    <Anchor href={href} ctx={ctx}>
      <Inline tokens={link.tokens} ctx={ctx} />
    </Anchor>
  );
}

// ---------------------------------------------------------------------------
// Chips.

const KNOWN = new Set<string>([...GLYPHS, "file", "folder", "folder-open", "search", "eye"]);
const glyph = (name: string): IconName => (KNOWN.has(name) ? name : name.startsWith("folder") ? "folder" : "file") as IconName;

function PlainChip({ glyph: g, label, href, struck, ctx }: { glyph: string; label: string; href?: string; struck?: boolean; ctx: Ctx }) {
  const body = (
    <>
      <span className="md-chip-icon" data-md-skip="">
        <Icon name={glyph(g)} size={12} />
      </span>
      <span className="md-chip-label">{label}</span>
    </>
  );
  const className = `md-chip ${struck ? "md-chip-gone" : ""} ${href ? "md-chip-link" : ""}`;
  return href ? (
    <Anchor href={href} ctx={ctx} className={className}>
      {body}
    </Anchor>
  ) : (
    <span className={className}>{body}</span>
  );
}

/** What a chip shows when hovered, unless the app says otherwise. */
function defaultPreview(chip: Chip, props: MarkdownProps): ChipPreview | null {
  if (chip.comment) return { kind: "comment", about: chip.comment.about, text: chip.comment.text };
  if (chip.image) {
    const src = fileSrc(expandHome(chip.image, props.homeDir));
    return src ? { kind: "image", src, ...(chip.note && { note: chip.note }) } : null;
  }
  return null;
}

function ChipView({ chip, label, ctx }: { chip: Chip; label: string; ctx: Ctx }) {
  const element = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<ChipPreview | null>(null);
  const hovering = useRef(false);
  const enter = () => {
    hovering.current = true;
    const props = ctx.props();
    const asked = props.chipPreview?.(chip);
    const settle = (p: ChipPreview | null | undefined) => {
      if (hovering.current) setPreview(p === undefined ? defaultPreview(chip, props) : p);
    };
    if (asked instanceof Promise) asked.then(settle, () => settle(undefined));
    else settle(asked);
  };
  const leave = () => {
    hovering.current = false;
    setPreview(null);
  };
  return (
    <span ref={element} className="md-chip" onPointerEnter={enter} onPointerLeave={leave} data-md-chip={chip.reference}>
      <span className="md-chip-icon" data-md-skip="">
        <Icon name={glyph(chip.glyph)} size={12} />
      </span>
      <span className="md-chip-label">{label}</span>
      {preview && element.current && createPortal(<ChipCard chip={element.current} preview={preview} />, overlayRoot())}
    </span>
  );
}

/** The card a hovered chip shows, above it where there's room, else below. */
function ChipCard({ chip, preview }: { chip: HTMLElement; preview: ChipPreview }) {
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const element = card.current!;
    const fit = () => setAt(place(chip.getBoundingClientRect(), { width: element.offsetWidth, height: element.offsetHeight }, { side: "above", align: "start", gap: 6 }));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [chip]);
  useCover(card);
  return (
    <div ref={card} className={`md-chip-card md-chip-card-${preview.kind}`} style={{ left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}>
      {preview.kind === "comment" ? (
        <>
          <div className="md-chip-quote">{preview.about}</div>
          <div>{preview.text}</div>
        </>
      ) : (
        <>
          <img src={preview.src} alt="" />
          {preview.note && <div className="md-chip-note">{preview.note}</div>}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pictures.

function expandHome(path: string, home: string | undefined): string {
  return path.startsWith("~/") && home ? `${home.replace(/\/$/, "")}/${path.slice(2)}` : path;
}

/** A file on this machine as the webview can load it. */
export function fileSrc(path: string): string {
  try {
    return convertFileSrc(path);
  } catch {
    // Outside Tauri (the demo in a browser).
    return `file://${path}`;
  }
}

const isAbsolute = (p: string) => p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p);

/**
 * Where an image's address can be loaded from: on the web, a local absolute
 * (or `~/`) path, or (in a file) one relative to it. Null when it isn't a
 * picture that can be drawn, as md.rs's `Picture::find`.
 */
export function pictureSource(url: string, props: Pick<MarkdownProps, "baseDir" | "homeDir">): { src: string; web: boolean; svg: boolean } | null {
  let u = url.startsWith("<") && url.endsWith(">") ? url.slice(1, -1) : url;
  if (u.startsWith("https://") || u.startsWith("http://")) return { src: u, web: true, svg: /\.svg(\?|#|$)/i.test(u) };
  u = u.split(/[#?]/)[0];
  if (!u || u.startsWith("data:")) return null;
  if (u.startsWith("file://")) u = u.slice("file://".length).replace(/^\/(?=[a-zA-Z]:)/, "");
  else if (u.includes("://")) return null;
  u = u.replaceAll("%20", " ");
  u = expandHome(u, props.homeDir);
  let path: string;
  if (isAbsolute(u)) path = u;
  else if (props.baseDir && !u.startsWith("~/")) path = `${props.baseDir.replace(/\/$/, "")}/${u.replace(/^\.\//, "")}`;
  else return null;
  const svg = /\.svg$/i.test(path);
  if (!svg && !isImage(path)) return null;
  return { src: fileSrc(path), web: false, svg };
}

function Figures({ figures, ctx, align }: { figures: Figure[]; ctx: Ctx; align?: "left" | "center" | "right" }) {
  const justify = align === "center" ? "center" : align === "right" ? "flex-end" : undefined;
  return (
    <div className={ctx.page ? "md-page-images" : "md-images"} style={justify ? { justifyContent: justify } : undefined}>
      {figures.map((f, i) => (
        <Picture key={`${i}:${f.url}`} figure={f} ctx={ctx} />
      ))}
    </div>
  );
}

/** A picture carried in its own address, such as the icon in a language server's hover: drawn in the line, at its own size. */
function InlineImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="md-image-missing">[{alt || "image"}]</span>;
  return <img className="md-inline-image" src={src} alt={alt} onError={() => setFailed(true)} draggable={false} />;
}

function Picture({ figure, ctx }: { figure: Figure; ctx: Ctx }) {
  const source = pictureSource(figure.url, ctx.props())!;
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const alt = figure.alt || "image";
  const open = (e: ReactMouseEvent) => follow(figure.url, e, ctx);
  if (ctx.page) {
    const { width, height } = figure.sizing;
    const style: CSSProperties = {
      width: typeof width === "number" ? `${width}px` : width,
      height: height && width === undefined ? `${height}px` : undefined,
      aspectRatio: typeof width === "number" && height ? `${width} / ${height}` : undefined,
    };
    if (state === "failed") return <span className="md-image-missing">[{alt}]</span>;
    return <img className="md-page-image" src={source.src} alt={figure.alt} style={style} onError={() => setState("failed")} draggable={false} />;
  }
  if (source.web) {
    return (
      <a className={`md-image md-web-image md-image-${state}`} href={figure.url} onClick={open} draggable={false}>
        {state !== "ready" && <span className={state === "failed" ? "md-link" : "md-image-alt"}>{alt}</span>}
        {state !== "failed" && <img src={source.src} alt={figure.alt} onLoad={() => setState("ready")} onError={() => setState("failed")} draggable={false} />}
      </a>
    );
  }
  if (state === "failed") return <span className="md-image-missing">[{alt}]</span>;
  return (
    <a className={`md-image ${source.svg ? "md-svg" : ""}`} href={figure.url} onClick={open} draggable={false}>
      <img src={source.src} alt={figure.alt} onError={() => setState("failed")} draggable={false} />
    </a>
  );
}

// ---------------------------------------------------------------------------
// Blocks.

function List({ list, ctx, attrs }: { list: Tokens.List; ctx: Ctx; attrs: Attrs }) {
  const start = typeof list.start === "number" ? list.start : 1;
  const Tag = list.ordered ? "ol" : "ul";
  return (
    <Tag className={`md-list ${list.loose ? "md-loose" : ""}`} {...attrs}>
      {list.items.map((item, i) => (
        <li key={i} className="md-item">
          <span className="md-marker" data-md-skip="">
            {item.task ? (
              <span className={`md-check ${item.checked ? "md-checked" : ""}`}>{item.checked && <Icon name="check" size={10} />}</span>
            ) : list.ordered ? (
              `${start + i}.`
            ) : (
              "•"
            )}
          </span>
          <div className="md-item-body">{drawBlocks(item.tokens.filter((t) => t.type !== "checkbox"), ctx)}</div>
        </li>
      ))}
    </Tag>
  );
}

function Table({ table, ctx, attrs }: { table: Tokens.Table; ctx: Ctx; attrs: Attrs }) {
  const widths = columnWidths(table);
  const align = (a: Tokens.TableCell["align"]) => (a === "center" || a === "right" ? { textAlign: a } : undefined);
  return (
    <div className="md-table" {...attrs}>
      <table>
        <colgroup>
          {widths.map((w, i) => (
            <col key={i} style={{ width: `${w * 100}%` }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {table.header.map((cell, i) => (
              <th key={i} style={align(cell.align)}>
                <Inline tokens={cell.tokens} ctx={ctx} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, i) => (
                <td key={i} style={align(cell.align)}>
                  <Inline tokens={cell.tokens} ctx={ctx} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** HTML shows as its text, except the pictures READMEs put in `<img>` tags. */
function HtmlBlock({ html, ctx, attrs }: { html: string; ctx: Ctx; attrs: Attrs }) {
  const text = stripTags(html);
  const figures = htmlImages(html)
    .filter((i) => pictureSource(i.src, ctx.props()))
    .map((i) => ({ url: i.src, alt: i.alt, sizing: i.sizing }));
  if (!figures.length) {
    return text ? (
      <div className="md-p md-html" {...attrs}>
        {text}
      </div>
    ) : null;
  }
  const align = htmlAlign(html);
  return (
    <div className="md-figured" {...attrs} style={{ textAlign: align }}>
      {text && <p className="md-p">{text}</p>}
      <Figures figures={figures} ctx={ctx} align={align} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Code.

/** Highlighted code, by language and text: finished blocks in a long thread aren't coloured twice. */
const coloured = new Map<string, string>();

function colour(code: string, lang: string): string | undefined {
  const language = languageFor(lang);
  if (language === undefined) return undefined;
  const key = `${lang}\u0000${code}`;
  let html = coloured.get(key);
  if (html === undefined) {
    html = highlightHtml(code, language);
    if (coloured.size > 400) coloured.clear();
    coloured.set(key, html);
  }
  return html;
}

/** How often a block still streaming in is coloured again; what came since shows plain till then. */
const LIVE_EVERY = 150;

function useColoured(code: string, lang: string, live: boolean): string {
  const [, redraw] = useState(0);
  const language = lang ? languageFor(lang) : null;
  useEffect(() => {
    if (lang && language === undefined) {
      let on = true;
      loadLanguage(lang).then(() => on && redraw((n) => n + 1));
      return () => {
        on = false;
      };
    }
  }, [lang, language]);
  const last = useRef<{ code: string; html: string; at: number } | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!lang || language === null) return escapeHtml(code);
  if (language === undefined) return escapeHtml(code);
  if (!live) {
    last.current = null;
    return colour(code, lang) ?? escapeHtml(code);
  }
  const prev = last.current;
  const now = performance.now();
  if (prev && prev.code === code) return prev.html;
  if (prev && code.startsWith(prev.code) && now - prev.at < LIVE_EVERY) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => redraw((n) => n + 1), LIVE_EVERY - (now - prev.at) + 5);
    return prev.html + escapeHtml(code.slice(prev.code.length));
  }
  const html = highlightHtml(code, language);
  last.current = { code, html, at: now };
  return html;
}

const sameAttrs = (a: Attrs, b: Attrs) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

const CodeBlock = memo(function CodeBlock({ code, lang, live, attrs }: { code: string; lang: string; live: boolean; attrs: Attrs }) {
  const html = useColoured(code, lang, live);
  return (
    <div className="md-codeblock" {...attrs} data-md-lang={lang || undefined}>
      <pre className="md-pre" data-md-code="">
        <code dangerouslySetInnerHTML={{ __html: html || "\u200b" }} />
      </pre>
      <CopyButton text={code} />
    </div>
  );
}, (a, b) => a.code === b.code && a.lang === b.lang && a.live === b.live && sameAttrs(a.attrs, b.attrs));

/** How long the copy button says "Copied". */
const COPIED_FOR = 1500;

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    copyText(text).then(
      () => {
        setCopied(true);
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), COPIED_FOR);
      },
      () => {},
    );
  };
  return (
    <button type="button" className={`md-copy ${copied ? "md-copied" : ""}`} onClick={copy} data-md-skip="" tabIndex={-1}>
      {copied && <Icon name="check" size={11} />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** What each diagram drew last, by source, so a redrawn block doesn't flash its code. */
const diagrams = new Map<string, string | null>();

const Diagram = memo(function Diagram({ code, attrs }: { code: string; attrs: Attrs }) {
  const frame = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null | undefined>(() => diagrams.get(code));
  const [scheme, setScheme] = useState(0);
  useEffect(() => onSchemeChange(() => setScheme((n) => n + 1)), []);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    let live = true;
    renderDiagram(code, diagramColors(element)).then((drawn) => {
      diagrams.set(code, drawn);
      if (live) setSvg(drawn);
    });
    return () => {
      live = false;
    };
  }, [code, scheme]);
  // Until it's drawn, and if it can't be, it's code.
  if (!svg) {
    return (
      <div ref={frame} className="md-diagram-pending">
        <CodeBlock code={code} lang="mermaid" live={false} attrs={attrs} />
      </div>
    );
  }
  return (
    <div ref={frame} className="md-codeblock md-mermaid" {...attrs} data-md-lang="mermaid">
      <div className="md-mermaid-frame" dangerouslySetInnerHTML={{ __html: svg }} />
      <CopyButton text={code} />
    </div>
  );
}, (a, b) => a.code === b.code && sameAttrs(a.attrs, b.attrs));

export type { Chip, Comment, LinkTarget };
