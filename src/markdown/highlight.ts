// Code in colour, without an editor: Lezer's parsers (CodeMirror's language
// data, each loaded the first time a fence names it) walked with a tag
// highlighter whose classes take the theme's syntax colours (markdown.css).
import { LanguageDescription, type Language } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";

const highlighter = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.operatorKeyword, t.modifier], class: "hl-keyword" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: "hl-comment" },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], class: "hl-string" },
  { tag: [t.regexp, t.escape], class: "hl-escape" },
  { tag: [t.number, t.integer, t.float, t.bool, t.null, t.atom, t.unit], class: "hl-number" },
  { tag: [t.constant(t.name), t.standard(t.name), t.self], class: "hl-constant" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName, t.labelName], class: "hl-function" },
  { tag: [t.typeName, t.className, t.namespace, t.definition(t.typeName)], class: "hl-type" },
  { tag: [t.propertyName, t.definition(t.propertyName), t.tagName, t.special(t.variableName)], class: "hl-property" },
  { tag: [t.attributeName], class: "hl-attribute" },
  { tag: [t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator, t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator], class: "hl-operator" },
  { tag: [t.meta, t.processingInstruction, t.documentMeta, t.annotation], class: "hl-preproc" },
  { tag: [t.heading, t.strong], class: "hl-title" },
  { tag: [t.emphasis], class: "hl-em" },
  { tag: [t.link, t.url], class: "hl-link" },
  { tag: [t.inserted], class: "hl-string" },
  { tag: [t.deleted, t.invalid], class: "hl-property" },
]);

/** What code blocks call languages that go by another name. */
const ALIASES: Record<string, string> = {
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  console: "shell",
  shellscript: "shell",
  ts: "typescript",
  js: "javascript",
  rs: "rust",
  py: "python",
  rb: "ruby",
  yml: "yaml",
  md: "markdown",
  "c++": "cpp",
  objc: "objective-c",
  kt: "kotlin",
  golang: "go",
  jsonc: "json",
  html: "html",
  xml: "xml",
  svg: "xml",
  plist: "xml",
};

const loaded = new Map<string, Language | null>();
const loading = new Map<string, Promise<Language | null>>();

function describe(name: string): LanguageDescription | null {
  const key = ALIASES[name] ?? name;
  return LanguageDescription.matchLanguageName(languages, key, true) ?? LanguageDescription.matchFilename(languages, `x.${name}`);
}

/** A fence's language, if it's loaded; `undefined` while it isn't yet, `null` when there's none. */
export function languageFor(lang: string): Language | null | undefined {
  const name = lang.trim().split(/[\s:{,]/)[0].toLowerCase();
  if (!name) return null;
  return loaded.get(name);
}

/** Load a fence's language; resolves once `languageFor` has it. */
export function loadLanguage(lang: string): Promise<Language | null> {
  const name = lang.trim().split(/[\s:{,]/)[0].toLowerCase();
  if (loaded.has(name)) return Promise.resolve(loaded.get(name)!);
  let pending = loading.get(name);
  if (!pending) {
    const description = describe(name);
    pending = (description ? description.load().then((support) => support.language) : Promise.resolve(null))
      .catch(() => null)
      .then((language) => {
        loaded.set(name, language);
        loading.delete(name);
        return language;
      });
    loading.set(name, pending);
  }
  return pending;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
export const escapeHtml = (s: string) => s.replace(/[&<>]/g, (c) => ESCAPES[c]);

/** `code` as HTML with `hl-*` spans, in `language`; escaped plain text without one. */
export function highlightHtml(code: string, language: Language | null | undefined): string {
  if (!language) return escapeHtml(code);
  let out = "";
  let at = 0;
  try {
    const tree = language.parser.parse(code);
    highlightTree(tree, highlighter, (from, to, classes) => {
      if (from > at) out += escapeHtml(code.slice(at, from));
      out += `<span class="${classes}">${escapeHtml(code.slice(from, to))}</span>`;
      at = to;
    });
  } catch {
    return escapeHtml(code);
  }
  return out + escapeHtml(code.slice(at));
}
