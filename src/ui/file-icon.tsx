import { fileKind, TINTS } from "./file-kind";
import { Icon } from "./icon";

/** A file's glyph, tinted by its language. */
export function FileIcon({ path, size = 14, className = "" }: { path: string; size?: number; className?: string }) {
  const { icon, tint } = fileKind(path);
  return <Icon name={icon} size={size} className={`file-icon ${className}`} style={{ color: TINTS[tint] }} />;
}
