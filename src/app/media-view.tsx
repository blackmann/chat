// Images and videos open in a tab as pictures rather than text (media.rs).
// Images the webview decodes are drawn as they are; the rest, and videos, are
// drawn from a still Quick Look renders. Videos play in the system's player.
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { ipc, type Path } from "../ipc";
import { Button, EmptyState, Icon, Spinner } from "../ui";

export type MediaKind = "image" | "still" | "video";

/** What kind of picture a file makes, judged by its extension. */
export function mediaKind(path: Path): MediaKind | null {
  const ext = /\.([^./]+)$/.exec(path)?.[1].toLowerCase();
  switch (ext) {
    case "png": case "jpg": case "jpeg": case "gif": case "webp": case "bmp": case "ico": case "avif":
      return "image";
    // The webview can't be counted on for these: Quick Look draws them.
    case "tif": case "tiff": case "icns": case "heic": case "heif":
      return "still";
    case "mp4": case "m4v": case "mov": case "mkv": case "webm": case "avi":
      return "video";
    default:
      return null;
  }
}

export function MediaView({ path, kind, shown }: { path: Path; kind: MediaKind; shown: string }) {
  // The file to draw: undefined while a still is made, null if none could be.
  const [picture, setPicture] = useState<Path | null | undefined>(kind === "image" ? path : undefined);
  useEffect(() => {
    if (kind === "image") return setPicture(path);
    let live = true;
    setPicture(undefined);
    ipc.mediaStill(path).then((still) => live && setPicture(still), () => live && setPicture(null));
    return () => {
      live = false;
    };
  }, [path, kind]);
  const video = kind === "video";
  const glyph = video ? "file-video" : "file-image";
  const play = (
    <Button variant="ghost" size="sm" onClick={() => void ipc.openInDefaultApp(path).catch(() => {})}>
      {video ? "Play in default app" : "Open in default app"}
    </Button>
  );
  if (picture === undefined) return <div className="file-tab media-waiting"><Spinner /></div>;
  if (picture === null) {
    return (
      <div className="file-tab">
        <EmptyState icon={glyph} title={shown} detail={video ? "No preview could be made of this video." : "This image couldn't be read."}>
          {play}
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="file-tab media">
      <div className="file-picture">
        <img src={convertFileSrc(picture)} alt={shown} draggable={false} onError={() => setPicture(null)} />
      </div>
      <div className="media-foot">
        <Icon name={glyph} size={14} className="quiet" />
        <span className="pane-note">{shown}</span>
        {play}
      </div>
    </div>
  );
}
