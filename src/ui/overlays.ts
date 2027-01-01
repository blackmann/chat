/*
 * Everything that floats (popovers, menus, tooltips, toasts, dialogs) goes in
 * one container at the end of the body, so it's always drawn over the app,
 * whatever stacking contexts the app makes.
 */

export function overlayRoot(): HTMLElement {
  let root = document.getElementById("overlays");
  if (!root) {
    root = document.createElement("div");
    root.id = "overlays";
    document.body.append(root);
  }
  return root;
}
