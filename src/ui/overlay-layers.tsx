import { createPortal } from "react-dom";
import { DialogLayer } from "./dialog";
import { overlayRoot } from "./overlays";
import { ToastLayer } from "./toast";

/** What's shown from anywhere: toasts, and dialogs asked for with `ask`, `confirm` and `prompt`. Mount once. */
export function Overlays() {
  return createPortal(
    <>
      <ToastLayer />
      <DialogLayer />
    </>,
    overlayRoot(),
  );
}
