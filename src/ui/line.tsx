import type { CSSProperties } from "react";

interface Props {
  text: string;
  /** A trailing note in another colour, such as a file's folder; it's what gives way first. */
  detail?: string;
  detailColor?: string;
  className?: string;
  style?: CSSProperties;
}

/** One line of text that ends in an ellipsis when it runs out of room. */
export function Line({ text, detail, detailColor = "var(--muted)", className = "", style }: Props) {
  // Line breaks would only be drawn as spaces.
  const flat = (s: string) => s.replace(/\r\n|[\n\r\u2028\u2029]/g, " ");
  return (
    <span className={`line ${className}`} style={style}>
      <span className="line-text">{flat(text)}</span>
      {detail && (
        <span className="line-detail" style={{ color: detailColor }}>
          {flat(detail)}
        </span>
      )}
    </span>
  );
}

/** The file name and its directory, split for "name dir" rows. */
export function splitPath(path: string): [name: string, dir: string] {
  const at = path.lastIndexOf("/");
  return at < 0 ? [path, ""] : [path.slice(at + 1), path.slice(0, at)];
}
