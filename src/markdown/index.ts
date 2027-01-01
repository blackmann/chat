// Markdown as the transcript and file pages draw it.
export { Markdown, fileSrc, openExternal, pictureSource, type MarkdownProps, type ChipPreview, type CanvasInfo } from "./markdown";
export {
  parseLink,
  parseChip,
  pathSpans,
  isPath,
  spacedPath,
  filePath,
  threadLink,
  canvasLink,
  isWeb,
  percentDecode,
  commentFromReference,
  THREAD_LINK,
  CANVAS_LINK,
  type LinkTarget,
  type Lines,
  type Chip,
  type Comment,
} from "./links";
export { parse, normalize, endsInOpenFence, type Block, type Parsed } from "./parse";
export { blockOf, blockText, textOffset, textRange } from "./offsets";
export { highlightHtml, loadLanguage, languageFor } from "./highlight";
