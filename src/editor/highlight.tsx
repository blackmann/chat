import type { Language } from "@codemirror/language";
import { highlightTree, tags as t, tagHighlighter } from "@lezer/highlight";
import { memo, useSyncExternalStore, type ReactNode } from "react";
import { languageFor, languageVersion, loadLanguage, onLanguageLoaded } from "./languages";
import "./syntax.css";

/*
 * Syntax colours by class, one per role the GPUI app's tree-sitter theme
 * coloured (One Light / One Dark, see theme.css), so the editor, diffs, code
 * blocks and hover cards all colour code alike, and a theme switch is free.
 */

export const codeHighlighter = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier], class: "sx-keyword" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: "sx-comment" },
  { tag: [t.string, t.docString, t.character, t.attributeValue, t.inserted], class: "sx-string" },
  { tag: [t.special(t.string), t.regexp, t.escape], class: "sx-string-special" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.constant(t.variableName), t.changed], class: "sx-number" },
  { tag: [t.typeName, t.className, t.standard(t.typeName)], class: "sx-type" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName], class: "sx-function" },
  { tag: [t.propertyName, t.definition(t.propertyName), t.deleted], class: "sx-property" },
  { tag: [t.attributeName], class: "sx-attribute" },
  { tag: [t.tagName, t.heading], class: "sx-tag" },
  { tag: [t.labelName], class: "sx-label" },
  { tag: [t.self, t.special(t.variableName)], class: "sx-special" },
  { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator, t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator], class: "sx-operator" },
  { tag: [t.processingInstruction, t.meta, t.documentMeta], class: "sx-preproc" },
  { tag: [t.link], class: "sx-link" },
  { tag: [t.url], class: "sx-url" },
  { tag: [t.strong], class: "sx-strong" },
  { tag: [t.emphasis], class: "sx-emphasis" },
  { tag: [t.invalid], class: "sx-invalid" },
]);

/** A line's coloured spans: [from, to, class], relative to the line. */
export type LineSpans = [number, number, string][];

/** Past these, code shows plain: colouring it would stall the view, as in the old app. */
export const MAX_HIGHLIGHT_BYTES = 1_500_000;
export const MAX_HIGHLIGHT_LINES = 40_000;

/** Each line's colours, for a text read by `language`. Lines are split at `\n`. */
export function highlightLines(text: string, language: Language): LineSpans[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const out: LineSpans[] = starts.map(() => []);
  if (text.length > MAX_HIGHLIGHT_BYTES || starts.length > MAX_HIGHLIGHT_LINES) return out;
  let line = 0;
  highlightTree(language.parser.parse(text), codeHighlighter, (from, to, classes) => {
    while (line + 1 < starts.length && starts[line + 1] <= from) line++;
    // A span across lines (a block comment) is cut at each line's end.
    for (let n = line, at = from; n < starts.length && at < to; n++) {
      const end = n + 1 < starts.length ? Math.min(to, starts[n + 1] - 1) : to;
      if (end > at) out[n].push([at - starts[n], end - starts[n], classes]);
      at = n + 1 < starts.length ? starts[n + 1] : to;
    }
  });
  return out;
}

/** The parser for a file name or tag, once loaded; null before (it starts loading) or when there's none. */
export function loadedLanguage(nameOrTag: string): Language | null {
  const description = languageFor(nameOrTag);
  if (!description) return null;
  if (description.support) return description.support.language;
  void loadLanguage(description);
  return null;
}

/** A grammar for a name or tag, rendering again once it has loaded. */
export function useLanguage(nameOrTag: string): Language | null {
  useSyncExternalStore(onLanguageLoaded, languageVersion);
  return loadedLanguage(nameOrTag);
}

/** A line's text in coloured spans. */
export function spansToNodes(text: string, spans: LineSpans | undefined): ReactNode {
  if (!spans?.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [from, to, cls] of spans) {
    if (from > at) out.push(text.slice(at, from));
    out.push(
      <span key={from} className={cls}>
        {text.slice(from, to)}
      </span>,
    );
    at = to;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

// Highlighted texts, in two generations: recent ones survive a full cache.
const CACHE = 256;
let fresh = new Map<string, LineSpans[]>();
let old = new Map<string, LineSpans[]>();

function cachedLines(code: string, lang: string, language: Language): LineSpans[] {
  const key = `${lang}\u0000${code}`;
  let hit = fresh.get(key) ?? old.get(key);
  if (!hit) hit = highlightLines(code, language);
  if (!fresh.has(key)) {
    if (fresh.size >= CACHE) [old, fresh] = [fresh, new Map()];
    fresh.set(key, hit);
  }
  return hit;
}

const Highlighted = memo(function Highlighted({ code, lang }: { code: string; lang: string }) {
  const language = useLanguage(lang);
  if (!language) return <>{code}</>;
  const lines = cachedLines(code, lang, language);
  const texts = code.split("\n");
  return (
    <>
      {texts.map((text, n) => (
        <span key={n}>
          {spansToNodes(text, lines[n])}
          {n < texts.length - 1 ? "\n" : null}
        </span>
      ))}
    </>
  );
});

/**
 * Code coloured in its language (a file name or a fence's tag), for the
 * Markdown renderer and hover cards: no editor, parsed once and cached.
 * Shows plain until the grammar has loaded, then colours itself.
 */
export function highlight(code: string, lang: string): ReactNode {
  return <Highlighted code={code} lang={lang} />;
}

/** A read-only block of coloured code. */
export function CodeBlock({ code, lang, className = "" }: { code: string; lang: string; className?: string }) {
  return (
    <pre className={`code-block selectable ${className}`}>
      <code>{highlight(code, lang)}</code>
    </pre>
  );
}
