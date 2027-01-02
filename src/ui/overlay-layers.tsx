import { createPortal } from "react-dom";
import { DialogLayer } from "./dialog";
import { overlayRoot } from "./overlays";
import { TextMenu } from "./text-menu";
import { ToastLayer } from "./toast";

/** What's shown from anywhere: toasts, dialogs asked for with `ask`, `confirm` and `prompt`, and text's right-click menu. Mount once. */
export function Overlays() {
  return createPortal(
    <>
      <ToastLayer />
      <DialogLayer />
      <TextMenu />
    </>,
    overlayRoot(),
  );
}
