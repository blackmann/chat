import { isMac, strokes } from "./keys";

interface Props {
  /** A binding's spelling, such as `secondary-shift-o`. */
  keys: string;
  /** Each key on its own cap; otherwise plain text, as in a menu or tooltip. */
  caps?: boolean;
  className?: string;
}

/** A shortcut as the system writes it: ⌘⇧O on a Mac, Ctrl+Shift+O elsewhere. */
export function Kbd({ keys, caps, className = "" }: Props) {
  const all = strokes(keys);
  if (!caps) {
    const text = all.map((k) => k.join(isMac ? "" : "+")).join(" ");
    return <kbd className={`kbd ${className}`}>{text}</kbd>;
  }
  return (
    <span className={`kbd-caps ${className}`}>
      {all.flat().map((key, i) => (
        <kbd key={i} className="kbd-cap">
          {key}
        </kbd>
      ))}
    </span>
  );
}
