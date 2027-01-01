// Code in colour as HTML, for Markdown's fences (drawn as they stream, so as
// strings rather than React nodes). The grammars and the colours are the
// editor's (src/editor/highlight.tsx, languages.ts): one highlighter for all
// the code the app shows.
import type { Language } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { codeHighlighter } from "../editor/highlight";
import { languageFor as describe, loadLanguage as load } from "../editor/languages";

/** A fence's tag, as the grammars are looked up: its first word. */
const tag = (lang: string) => lang.trim().split(/[\s:{,]/)[0].toLowerCase();

// Tags whose grammar failed to load: none, rather than forever loading.
const failed = new Set<string>();

/** A fence's language, if it's loaded; `undefined` while it isn't yet, `null` when there's none. */
export function languageFor(lang: string): Language | null | undefined {
  const name = tag(lang);
  if (!name || failed.has(name)) return null;
  const description = describe(name);
  if (!description) return null;
  return description.support?.language;
}

/** Load a fence's language; resolves once `languageFor` has it. */
export function loadLanguage(lang: string): Promise<Language | null> {
  const name = tag(lang);
  const description = name && !failed.has(name) ? describe(name) : null;
  if (!description) return Promise.resolve(null);
  return load(description).then(
    (support) => support.language,
    () => {
      failed.add(name);
      return null;
    },
  );
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
export const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ESCAPES[c]);

/** `code` as HTML with the editor's `sx-*` spans, in `language`; escaped plain text without one. */
export function highlightHtml(code: string, language: Language | null | undefined): string {
  if (!language) return escapeHtml(code);
  let out = "";
  let at = 0;
  try {
    const tree = language.parser.parse(code);
    highlightTree(tree, codeHighlighter, (from, to, classes) => {
      if (from > at) out += escapeHtml(code.slice(at, from));
      out += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`;
      at = to;
    });
  } catch {
    return escapeHtml(code);
  }
  return out + escapeHtml(code.slice(at));
}
