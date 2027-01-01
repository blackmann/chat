/*
 * A picture's change (media.rs's image_diff): before and after, side by side
 * or one above the other, each with its size, or why it isn't there.
 */

export interface ImageSide {
  /** Anything an <img> takes: a data URL, a blob URL, an asset URL. */
  src: string;
  /** Its file size, shown beside its title. */
  bytes?: number;
}

/** A file's size, briefly. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Side({ title, tint, image, absent }: { title: string; tint: string; image: ImageSide | null; absent: string }) {
  return (
    <div className="image-diff-side">
      <div className="image-diff-title">
        <span className="image-diff-dot" style={{ background: tint }} />
        <span className="image-diff-label">{title}</span>
        {image?.bytes !== undefined && <span className="image-diff-size">{sizeLabel(image.bytes)}</span>}
      </div>
      <div className="image-diff-picture">{image ? <img src={image.src} alt={title} draggable={false} /> : <span className="image-diff-absent">{absent}</span>}</div>
    </div>
  );
}

export function ImageDiff({ old, new: now, stacked = false }: { old: ImageSide | null; new: ImageSide | null; stacked?: boolean }) {
  return (
    <div className="image-diff" data-stacked={stacked || undefined}>
      <Side title="Before" tint="var(--red)" image={old} absent="Didn't exist" />
      <div className="image-diff-rule" />
      <Side title="After" tint="var(--green)" image={now} absent="Deleted" />
    </div>
  );
}
