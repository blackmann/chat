/** A count in mono on a quiet chip, as beside a section's heading. */
export function CountBadge({ count, className = "" }: { count: number; className?: string }) {
  return <span className={`count-badge ${className}`}>{count}</span>;
}
