// Ranking what `@` can mention, as the GPUI app's mentions.rs did: the query's
// characters in order, scored up for runs and for landing on the file name.

/** As `mention_index` sends it: `kind` is `file`, `dir` or a symbol's keyword. */
export interface Candidate {
  label: string;
  detail: string;
  sent: string;
  path: string;
  kind: string;
}

export interface Indexed extends Candidate {
  /** Lowercased text matched against, and where its last component starts. */
  search: string;
  base: number;
  depth: number;
  symbol: boolean;
}

/** Suggestions shown at once. */
export const SHOWN = 50;

export function prepare(items: Candidate[]): Indexed[] {
  return items.map((c) => {
    const symbol = c.kind !== "file" && c.kind !== "dir";
    if (symbol) return { ...c, search: c.label.toLowerCase(), base: 0, depth: 0, symbol };
    const rel = c.detail ? `${c.detail}/${c.label}` : c.label;
    return { ...c, search: rel.toLowerCase(), base: rel.length - c.label.length, depth: rel.split("/").length - 1, symbol };
  });
}

/** How well `query` (lowercased) matches; null when its characters aren't all there in order. */
export function score(query: string, item: Indexed): number | null {
  let total = 0;
  let last = -1;
  let from = 0;
  for (const q of query) {
    const i = item.search.indexOf(q, from);
    if (i < 0) return null;
    if (last >= 0 && i === last + 1) total += 8;
    if (i >= item.base) total += 4;
    if (i === item.base) total += 12;
    last = i;
    from = i + q.length;
  }
  if (item.search.slice(item.base).startsWith(query)) total += 30;
  // Symbols are many; files and folders come first on a tie.
  if (item.symbol) total -= 6;
  return total - Math.trunc(item.search.length / 8) - item.depth;
}

/** What matches, best first. With no query, the files and folders nearest the top. */
export function rank(items: Indexed[], query: string, limit = SHOWN): Indexed[] {
  const q = query.toLowerCase();
  if (!q) {
    return items
      .filter((c) => !c.symbol)
      .sort((a, b) => a.depth - b.depth || Number(a.kind === "file") - Number(b.kind === "file") || (a.search < b.search ? -1 : a.search > b.search ? 1 : 0))
      .slice(0, limit);
  }
  const ranked: [number, Indexed][] = [];
  for (const c of items) {
    const s = score(q, c);
    if (s !== null) ranked.push([s, c]);
  }
  ranked.sort((a, b) => b[0] - a[0] || a[1].search.length - b[1].search.length);
  return ranked.slice(0, limit).map(([, c]) => c);
}
