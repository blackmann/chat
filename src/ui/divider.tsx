/** A short upright line between groups of controls in a bar. */
export function Divider({ className = "" }: { className?: string }) {
  return <span className={`divider ${className}`} role="separator" aria-orientation="vertical" />;
}
