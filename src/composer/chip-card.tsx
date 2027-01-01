// What a hovered chip shows (composer.rs's image_card and comment_card): a
// comment's quote and what was said, or a picture shrunk to fit (never
// grown) with an annotation's note under it. Above the chip where there's
// room, else below.
import { convertFileSrc } from "@tauri-apps/api/core";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { annotationNote, commentFromReference } from "../markdown/links";
import { overlayRoot, place, useCover } from "../ui";
import type { Chip } from "./doc";

function src(path: string): string {
  try {
    return convertFileSrc(path);
  } catch {
    return `file://${path}`;
  }
}

export function ChipCard({ chip, element }: { chip: Chip; element: HTMLElement }) {
  const card = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [broken, setBroken] = useState(false);
  const comment = commentFromReference(chip.reference);
  useLayoutEffect(() => {
    const box = card.current;
    if (!box) return;
    const fit = () => setAt(place(element.getBoundingClientRect(), { width: box.offsetWidth, height: box.offsetHeight }, { side: "above", align: "start", gap: 6 }));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, [element]);
  useCover(card);
  if (!comment && (!chip.image || broken)) return null;
  const note = comment ? null : annotationNote(chip.reference);
  return createPortal(
    <div ref={card} className={`composer-card composer-card-${comment ? "comment" : "image"}`} style={{ left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}>
      {comment ? (
        <>
          <div className="composer-card-quote">{comment.about}</div>
          <div>{comment.text}</div>
        </>
      ) : (
        <>
          <img src={src(chip.image!)} alt="" onError={() => setBroken(true)} />
          {note && <div className="composer-card-note">{note}</div>}
        </>
      )}
    </div>,
    overlayRoot(),
  );
}
