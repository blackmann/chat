// Saving every open edit before the app restarts into a new build. Whatever
// holds unsaved edits (the file tabs) registers a saver; the install button
// runs them all when the backend asks (`update_restart`).

/** Saves what it holds; resolves `false` when something couldn't be (a
 *  conflict with the file on disk, say), so the restart is put off. */
export type EditsSaver = () => Promise<boolean>;

const savers = new Set<EditsSaver>();

/** Register a saver; the returned function unregisters it. */
export function registerEditsSaver(saver: EditsSaver): () => void {
  savers.add(saver);
  return () => savers.delete(saver);
}

/** Run every saver: `true` when everything is on disk. */
export async function saveAllEdits(): Promise<boolean> {
  const done = await Promise.all([...savers].map((save) => save().catch(() => false)));
  return done.every(Boolean);
}
