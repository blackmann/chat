import type { CSSProperties } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Asterisk,
  Bot,
  CaseSensitive,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  ChevronUp,
  CircleCheck,
  CircleX,
  Copy,
  Ellipsis,
  ExternalLink,
  Eye,
  File,
  Folder,
  FolderOpen,
  Info,
  LoaderCircle,
  Minus,
  Palette,
  PanelLeft,
  PanelRight,
  Plus,
  Replace,
  Search,
  Trash2,
  TriangleAlert,
  Undo,
  Volume2,
  VolumeX,
  X,
  createLucideIcon,
  type LucideIcon,
} from "lucide-react";
import { DRAWINGS, type Glyph } from "./glyphs";

export type { Glyph } from "./glyphs";
export { GLYPHS } from "./glyphs";

/** GPUI Component's own, not in Lucide: up and down chevrons, the up one faint. */
const SortDescending = createLucideIcon("sort-descending", [
  ["path", { d: "m7 15 5 5 5-5", key: "down" }],
  ["path", { d: "m7 9 5-5 5 5", opacity: "0.2", key: "up" }],
]);

/*
 * Lucide icons the GPUI app took from GPUI Component's own set, by Lucide's
 * names. Imported one by one, so only these are bundled.
 */
const LUCIDE = {
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  "arrow-up": ArrowUp,
  asterisk: Asterisk,
  bot: Bot,
  "case-sensitive": CaseSensitive,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-right": ChevronRight,
  "chevron-up": ChevronUp,
  "chevrons-up-down": ChevronsUpDown,
  "circle-check": CircleCheck,
  "circle-x": CircleX,
  copy: Copy,
  ellipsis: Ellipsis,
  "external-link": ExternalLink,
  eye: Eye,
  file: File,
  folder: Folder,
  "folder-open": FolderOpen,
  info: Info,
  "loader-circle": LoaderCircle,
  minus: Minus,
  palette: Palette,
  "panel-left": PanelLeft,
  "panel-right": PanelRight,
  plus: Plus,
  replace: Replace,
  search: Search,
  "sort-descending": SortDescending,
  trash: Trash2,
  "triangle-alert": TriangleAlert,
  undo: Undo,
  "volume-2": Volume2,
  "volume-x": VolumeX,
  x: X,
} satisfies Record<string, LucideIcon>;

export type LucideName = keyof typeof LUCIDE;
/** Any icon the app draws: one of its glyphs, or a Lucide icon by name. */
export type IconName = Glyph | LucideName;

interface Props {
  name: IconName;
  /** In pixels; 14 is the app's usual. */
  size?: number;
  className?: string;
  style?: CSSProperties;
  /** Read out in place of the icon; without one it's decoration. */
  label?: string;
}

export function Icon({ name, size = 14, className = "", style, label }: Props) {
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true };
  const drawing = DRAWINGS[name as Glyph];
  if (drawing) {
    return (
      <svg
        className={`icon ${className}`}
        width={size}
        height={size}
        viewBox={drawing.filled ? "0 0 16 16" : "0 0 24 24"}
        fill={drawing.filled ? "currentColor" : "none"}
        stroke={drawing.filled ? "none" : "currentColor"}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        style={style}
        {...a11y}
        dangerouslySetInnerHTML={{ __html: drawing.body }}
      />
    );
  }
  const Lucide = LUCIDE[name as LucideName];
  return <Lucide className={`icon ${className}`} size={size} style={style} {...a11y} />;
}
