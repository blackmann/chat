import { Icon } from "./icon";

/** How much of a long name's end always shows: the part that tells branches apart. */
const END = 12;

/** A branch name behind its glyph, in mono on a quiet chip; a long one is cut in the middle. */
export function BranchChip({ name, className = "" }: { name: string; className?: string }) {
  // The start gives way, with its ellipsis; the end stays whole. Side by side,
  // they read as one name while it fits.
  const long = name.length > END * 2;
  return (
    <span className={`branch-chip ${className}`} title={name}>
      <Icon name="branch" size={11} />
      {long ? (
        <span className="branch-chip-name">
          <span className="branch-chip-start">{name.slice(0, -END)}</span>
          <span className="branch-chip-end">{name.slice(-END)}</span>
        </span>
      ) : (
        <span className="branch-chip-name">
          <span className="branch-chip-start">{name}</span>
        </span>
      )}
    </span>
  );
}
