# Archived: the "1K users" thank-you note

A one-time note from the dev, shown in the popup in 1.6.0 and 1.6.1 to say thanks for 1,000 users.
It was removed after 1.6.1. The code is kept here so it can come back for a later milestone (5K, 10K…).
The full working version is also in git history (the last commit before the removal).

## What it did

- **Who saw it:** only people who already had the extension. An update set the flag to `pending`,
  a fresh install set it to `skip`, so new users never saw it.
- **How it looked:** an ASCII "1K" animation over the whole popup, then a card with the message,
  a "close" button and a "leave a review" link. After closing it never showed again.
- **Storage:** one `chrome.storage.local` key, `anime4k-1k-note`: `pending`, `seen` or `skip`.

## Files

| File | Goes back to |
|---|---|
| `thanks-note.ts` | `src/thanks-note.ts`: who gets the note (background and popup) |
| `popup-thanks.ts` | `src/popup-thanks.ts`: ASCII intro, card, close and review buttons |
| `popup-section.html` | `src/popup.html`, just before `<div class="tip" id="tip">` |
| `popup-thanks.css` | `src/popup.css`, just before `/* panels --- */` (see the note at its top) |
| `e2e-checks.mjs` | `test/firefox-manga-e2e.mjs` (two snippets, see the comments) |

## Bringing it back for a new milestone

1. Copy the files back as in the table.
2. Use a **new storage key** (for example `anime4k-5k-note`) in `thanks-note.ts`, so people who
   closed the 1K note still see the new one.
3. Change the number: the ASCII text (`'1K'`) and the caption (`'1,000 USERS'`) in `popup-thanks.ts`,
   and the badge, title and message in `popup-section.html`.
4. Hook it up again:
   - `src/background.ts`: `import { markNote } from './thanks-note';` and, in `onInstalled`,
     `await markNote(details.reason).catch(() => {});`. Remove the line there that deletes `anime4k-1k-note`.
   - `src/popup.ts`: `import { showThanks } from './popup-thanks';` and `void showThanks();` next to
     `showRateCard()`.
5. Tell users what is stored. Add the line back in `site/privacy.html` and `PRIVACY.md`:
   "Thank-you note: whether the one-time N-users note in the popup is waiting, was closed, or is
   not for you (installed after it), so it shows only once." Add it to the `storage` justification in
   `docs/STORE_LISTING.md` and to the reviewer notes in `docs/AMO_LISTING.md` too.
6. Plan its removal a few releases later, like this one.
