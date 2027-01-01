import { LanguageDescription, LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { elixir, graphql, hcl, makefile, prisma, zig } from "./modes";

/*
 * Which grammar reads a file, by its name, or a fenced code block, by its
 * tag: @codemirror/language-data's, loaded as they're first needed, plus the
 * few the GPUI app bundled that it doesn't carry.
 */

const stream = (name: string, parser: StreamParser<unknown>, extensions: string[], filename?: RegExp) =>
  LanguageDescription.of({
    name,
    extensions,
    filename,
    load: async () => new LanguageSupport(StreamLanguage.define({ ...parser, name: name.toLowerCase() })),
  });

const EXTRA = [
  stream("HCL", hcl as StreamParser<unknown>, ["tf", "tfvars", "hcl", "nomad"]),
  stream("Prisma", prisma as StreamParser<unknown>, ["prisma"]),
  stream("Zig", zig as StreamParser<unknown>, ["zig", "zon"]),
  stream("Elixir", elixir as StreamParser<unknown>, ["ex", "exs"]),
  stream("GraphQL", graphql as StreamParser<unknown>, ["graphql", "gql"]),
  stream("Makefile", makefile as StreamParser<unknown>, ["mk", "make"], /^(gnu)?makefile$/i),
];

const named = (name: string) => [...EXTRA, ...languages].find((d) => d.name === name) ?? null;

/** Names the old app knew that language-data spells differently, or lacks and something near reads well. */
const ALIASES: Record<string, string> = {
  rs: "Rust",
  ts: "TypeScript",
  mts: "TypeScript",
  cts: "TypeScript",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  pyi: "Python",
  golang: "Go",
  rb: "Ruby",
  rake: "Ruby",
  gemspec: "Ruby",
  cs: "C#",
  csharp: "C#",
  // No grammars of their own here; HTML's reads their tags well enough.
  astro: "HTML",
  erb: "HTML",
  ejs: "HTML",
  htm: "HTML",
  jsonc: "JSON",
  json5: "JSON",
  yml: "YAML",
  md: "Markdown",
  mdx: "Markdown",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  shell: "Shell",
  console: "Shell",
  terraform: "HCL",
  elixir: "Elixir",
  proto: "ProtoBuf",
  protobuf: "ProtoBuf",
  sc: "Scala",
  patch: "diff",
  make: "Makefile",
  makefile: "Makefile",
  cmake: "CMake",
  text: "",
  txt: "",
  plaintext: "",
};

/** The grammar for a file name (or path) or a fenced block's tag, if there's one. */
export function languageFor(nameOrTag: string): LanguageDescription | null {
  const lower = nameOrTag.trim().toLowerCase();
  const file = lower.slice(lower.lastIndexOf("/") + 1);
  if (!file) return null;
  const dot = file.lastIndexOf(".");
  const ext = dot < 0 ? file : file.slice(dot + 1);
  if (file === "cmakelists.txt") return named("CMake");
  const alias = ALIASES[ext] ?? (dot < 0 ? ALIASES[file] : undefined);
  if (alias !== undefined) return alias ? named(alias) : null;
  const extra = EXTRA.find((d) => d.extensions.includes(ext) || d.filename?.test(file));
  if (extra) return extra;
  return (
    LanguageDescription.matchFilename(languages, file) ??
    // A bare tag: a language's name or alias ("rust"), or an extension ("py").
    (dot < 0 ? (LanguageDescription.matchLanguageName(languages, file, false) ?? LanguageDescription.matchFilename(languages, `x.${file}`)) : null)
  );
}

/** The grammar's name for a file or tag, for showing and tests. */
export const languageName = (nameOrTag: string) => languageFor(nameOrTag)?.name ?? null;

const listeners = new Set<() => void>();
let loads = 0;

/** Load a grammar, telling whoever waits on `onLanguageLoaded` once it's in. */
export function loadLanguage(description: LanguageDescription): Promise<LanguageSupport> {
  if (description.support) return Promise.resolve(description.support);
  return description.load().then((support) => {
    loads++;
    for (const listener of listeners) listener();
    return support;
  });
}

/** Called each time a grammar finishes loading; returns the unsubscribe. */
export function onLanguageLoaded(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Counts loads, for `useSyncExternalStore` snapshots. */
export const languageVersion = () => loads;
