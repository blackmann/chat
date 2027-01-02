// Conventional commits: `fix(rail)!: keep the bar` is a tag and what it says.

const TAGGED = /^((feat|feature|fix|docs|style|refactor|perf|test|tests|build|ci|chore|revert|wip|release)(?:\([^()]+\))?(!)?):\s+(\S.*)$/i;

export type TagTone = "feat" | "fix" | "breaking" | "other";

export interface Tagged {
  /** As written, without the colon: `fix(rail)!`. */
  tag: string;
  tone: TagTone;
  rest: string;
}

/** A subject's tag and the rest of it; null for one that isn't conventional. */
export function conventional(subject: string): Tagged | null {
  const m = TAGGED.exec(subject);
  if (!m) return null;
  const type = m[2].toLowerCase();
  const tone = m[3] ? "breaking" : type === "feat" || type === "feature" ? "feat" : type === "fix" ? "fix" : "other";
  return { tag: m[1], tone, rest: m[4] };
}
