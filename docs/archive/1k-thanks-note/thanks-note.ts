// One-time thank-you note for reaching 1,000 users. It is for people who were already using
// the extension: an update marks it pending, a fresh install marks it skipped, so new users
// never see it. The popup shows it over its content until the user closes it.
// Remove this file (and its popup section) a few releases after 1.6.0.

const KEY = 'anime4k-1k-note';
type NoteState = 'pending' | 'seen' | 'skip';

async function read(): Promise<NoteState | undefined> {
  const v = (await chrome.storage.local.get(KEY))[KEY];
  return v === 'pending' || v === 'seen' || v === 'skip' ? v : undefined;
}

/** Background, on install or update. Never re-arms a note that was seen or skipped. */
export async function markNote(reason: string): Promise<void> {
  if (reason !== 'install' && reason !== 'update') return;
  if ((await read()) !== undefined) return;
  await chrome.storage.local.set({ [KEY]: reason === 'update' ? 'pending' : 'skip' });
}

/** Popup: true while the note waits to be read. */
export async function notePending(): Promise<boolean> {
  return (await read()) === 'pending';
}

/** Popup: the user closed the note. */
export async function noteSeen(): Promise<void> {
  await chrome.storage.local.set({ [KEY]: 'seen' });
}
