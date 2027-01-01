import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Path } from "../ipc";
import { EmptyState } from "../ui";
import { conflictRows, type ConflictRow } from "./conflicts";
import type { Take } from "./types";
import { VirtualList } from "./virtual-list";

/**
 * A conflicted file as VS Code shows one: the whole file, each conflict tinted
 * in place between its markers, with a row above it to accept the current
 * side, the incoming one, or both.
 */
export function ConflictView({ text, busy, onTake }: { path: Path; text: string | null; busy: boolean; onTake: (index: number, take: Take) => void }) {
  const parsed = useMemo(() => (text === null ? null : conflictRows(text)), [text]);
  const probe = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(19);
  useLayoutEffect(() => {
    const h = probe.current?.getBoundingClientRect().height;
    if (h) setHeight(h);
  }, []);
  if (!parsed)
    return (
      <EmptyState
        icon="triangle-alert"
        title="No lines to pick between"
        detail="One side deleted this file, or it isn't text. Accept one side of it whole with the buttons above."
      />
    );
  if (!parsed.blocks) return <EmptyState icon="circle-check" title="Every conflict is settled" detail="Mark the file as resolved to stage it." />;
  const { rows } = parsed;
  const widest = rows.reduce((n, r) => (r.kind === "actions" ? n : Math.max(n, r.number)), 1);
  const gutter = Math.max(3, String(widest).length) * 8 + 16;
  const row = (i: number) => <Row key={i} row={rows[i]} gutter={gutter} busy={busy} onTake={onTake} />;
  return (
    <div className="conflict-view">
      <div ref={probe} className="conflict-probe" aria-hidden>
        0
      </div>
      <VirtualList count={rows.length} rowHeight={height} row={row} className="conflict-list" />
    </div>
  );
}

function Row({ row, gutter, busy, onTake }: { row: ConflictRow; gutter: number; busy: boolean; onTake: (index: number, take: Take) => void }) {
  if (row.kind === "actions") {
    const action = (text: string, take: Take) => (
      <button type="button" className="conflict-action" disabled={busy} onClick={() => onTake(row.index, take)}>
        {text}
      </button>
    );
    return (
      <div className="conflict-row conflict-actions" style={{ paddingLeft: gutter }}>
        {action("Accept Current Change", "current")}
        <span className="conflict-bar">|</span>
        {action("Accept Incoming Change", "incoming")}
        <span className="conflict-bar">|</span>
        {action("Accept Both Changes", "both")}
      </div>
    );
  }
  return (
    <div className="conflict-row" data-region={row.region} data-marker={row.kind === "marker" || undefined}>
      <span className="conflict-number" style={{ width: gutter }}>
        {row.number}
      </span>
      <span className="conflict-text">{row.text}</span>
      {row.kind === "marker" && row.note && <span className="conflict-note">{row.note}</span>}
    </div>
  );
}
