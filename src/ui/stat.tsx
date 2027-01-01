/** "+12 −3" in the change colours; zero sides are left out. */
export function Stat({ adds, dels, className = "" }: { adds: number; dels: number; className?: string }) {
  if (!adds && !dels) return null;
  return (
    <span className={`stat ${className}`}>
      {adds > 0 && <span className="stat-adds">+{adds}</span>}
      {dels > 0 && <span className="stat-dels">−{dels}</span>}
    </span>
  );
}
