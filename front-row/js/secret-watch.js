// Several tabs of one browser share the saved secret. When one tab makes a new link, the others must let go of the old one.
/**
 * `read()` gives the secret saved now, `held()` the one this page uses. `gone()` runs when they differ.
 * Nothing saved at all (storage blocked or wiped) is no new link, so the page carries on. But this one key being removed is
 * a tab that made a new link and couldn't save it (see replaceSaved). Wiping everything sends an event without a key.
 */
export function watchSecret({ page = globalThis, doc = globalThis.document, storeKey, read, held, gone }) {
  const check = () => { const mine = held(), saved = read(); if (mine && saved && saved !== mine) gone(); };
  page.addEventListener('storage', (e) => { if (e.key !== storeKey) return; if (e.newValue === null && held()) gone(); else check(); });
  // A tab that was asleep or in the page cache can miss the event.
  page.addEventListener('pageshow', check);
  doc?.addEventListener('visibilitychange', check);
  return check;
}

/**
 * Save a new secret over the old one. If that fails, remove the old one, which also stops the other tabs, and try again.
 * 'saved', 'lost' (nothing is saved, so a reload forgets the new secret) or 'old' (the old one is still saved).
 * `storage()` is a function because touching localStorage can itself throw.
 */
export function replaceSaved(storage, key, value) {
  const put = () => { try { storage().setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  if (put()) return 'saved';
  try { storage().removeItem(key); } catch { /* looked at below */ }
  if (put()) return 'saved';
  try { return storage().getItem(key) === null ? 'lost' : 'old'; } catch { return 'lost'; }
}
