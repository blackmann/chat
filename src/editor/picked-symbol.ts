// The symbol last clicked in a diff, for F12 and ⇧F12 pressed afterwards
// (lsp.rs's look_at_picked): the keys are the app's, not the pane's, so the
// pane leaves how to look its pick up here.
export interface PickedSymbol {
  /** What holds the pick, so only it takes the pick back. */
  owner: unknown;
  look(kind: "definition" | "references"): void;
}

export const pickedSymbol: { current: PickedSymbol | null } = { current: null };

/** Forget `owner`'s pick (unpicked, or the pane went). */
export function unpick(owner: unknown) {
  if (pickedSymbol.current?.owner === owner) pickedSymbol.current = null;
}
