import type { IconName } from "./icon";

/*
 * What a file looks like in lists, as file_kind.rs had it: a glyph by kind,
 * and a tint by language, from the project lane colours so it follows light
 * and dark.
 */

export type Tint = "muted" | "blue" | "purple" | "green" | "yellow" | "red" | "cyan" | "orange" | "indigo";

export const TINTS: Record<Tint, string> = {
  muted: "var(--muted)",
  blue: "var(--lane-0)",
  purple: "var(--lane-1)",
  green: "var(--lane-2)",
  yellow: "var(--lane-3)",
  red: "var(--lane-4)",
  cyan: "var(--lane-5)",
  orange: "var(--lane-6)",
  indigo: "var(--lane-7)",
};

type Kind = [IconName, Tint];

const table = (rows: Array<[string, IconName, Tint]>) => new Map(rows.flatMap(([keys, icon, tint]) => keys.split(" ").map((key) => [key, [icon, tint] as Kind])));

// Well-known names.
const NAMES = table([
  ["cargo.toml", "package", "orange"],
  ["package.json deno.json go.mod pyproject.toml gemfile pubspec.yaml", "package", "red"],
  ["cargo.lock package-lock.json yarn.lock pnpm-lock.yaml bun.lockb go.sum poetry.lock gemfile.lock flake.lock", "file-lock", "muted"],
  [".gitignore .gitattributes .gitmodules .gitkeep", "branch", "orange"],
  ["dockerfile containerfile .dockerignore docker-compose.yml compose.yaml", "package", "blue"],
  ["makefile justfile rakefile procfile", "file-terminal", "yellow"],
  ["license license.md license.txt copying", "file-key", "yellow"],
]);

const EXTENSIONS = table([
  // Code, tinted by language.
  ["rs", "file-code", "orange"],
  ["ts tsx mts cts", "file-code", "blue"],
  ["js jsx mjs cjs", "file-code", "yellow"],
  ["py pyi", "file-code", "blue"],
  ["go", "file-code", "cyan"],
  ["swift", "file-code", "orange"],
  ["kt kts", "file-code", "purple"],
  ["java scala", "file-code", "red"],
  ["c h cpp cc cxx hpp hh m mm", "file-code", "indigo"],
  ["cs fs", "file-code", "purple"],
  ["rb erb", "file-code", "red"],
  ["php", "file-code", "indigo"],
  ["lua zig", "file-code", "orange"],
  ["ex exs erl hs ml clj elm", "file-code", "purple"],
  ["dart", "file-code", "cyan"],
  ["html htm", "file-code", "orange"],
  ["css", "file-code", "blue"],
  ["scss sass less", "file-code", "purple"],
  ["vue", "file-code", "green"],
  ["svelte astro", "file-code", "orange"],
  ["sh bash zsh fish ps1 bat cmd", "file-terminal", "green"],
  ["sql db sqlite sqlite3 prisma", "database", "cyan"],
  ["graphql gql proto", "braces", "purple"],
  // Data and config.
  ["json jsonc json5", "file-json", "yellow"],
  ["toml ini cfg conf properties editorconfig", "file-sliders", "muted"],
  ["yaml yml", "file-sliders", "purple"],
  ["xml plist", "file-code", "orange"],
  ["lock", "file-lock", "muted"],
  ["env pem key crt cer pub gpg asc", "file-key", "yellow"],
  ["csv tsv xls xlsx numbers parquet", "file-spreadsheet", "green"],
  // Prose.
  ["md mdx markdown", "file-text", "blue"],
  ["txt rst adoc org log", "file-text", "muted"],
  ["pdf", "file-text", "red"],
  // Media.
  ["png jpg jpeg gif webp ico bmp avif heic tiff", "file-image", "purple"],
  ["svg", "file-image", "yellow"],
  ["mp3 wav flac ogg m4a aac", "file-audio", "red"],
  ["mp4 mov mkv webm avi", "file-video", "red"],
  ["ttf otf woff woff2", "file-type", "red"],
  ["zip tar gz tgz bz2 xz 7z rar zst dmg jar", "file-archive", "yellow"],
]);

/** Extensions the highlighter knows that aren't above: code, untinted. */
const HIGHLIGHTED = new Set("rust typescript javascript python golang ruby rake gemspec hxx c++ csharp elixir shell console sc diff patch ejs make mk cmake tf tfvars hcl terraform nomad protobuf".split(" "));

/** The glyph and tint for a file, by its name first and then its extension. */
export function fileKind(path: string): { icon: IconName; tint: Tint } {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const named = NAMES.get(name) ?? (name.startsWith("readme") ? (["file-text", "blue"] as Kind) : name === ".env" || name.startsWith(".env.") ? (["file-key", "yellow"] as Kind) : undefined);
  if (named) return { icon: named[0], tint: named[1] };
  const dot = name.lastIndexOf(".");
  // A leading dot starts a name, not an extension.
  const ext = dot > 0 ? name.slice(dot + 1) : "";
  const kind = EXTENSIONS.get(ext);
  if (kind) return { icon: kind[0], tint: kind[1] };
  return { icon: HIGHLIGHTED.has(ext) ? "file-code" : "file", tint: "muted" };
}
