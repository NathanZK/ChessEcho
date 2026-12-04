/** Writes the history entry for a move from the `previous` page to `tab`: one entry per move between pages. */
export function writeTabEntry(previous: string, tab: string): void {
  // A choice made in a dialog takes the dialog's entry (F171).
  if (window.history.state?.dialog) {
    window.history.replaceState(null, '', `#${tab}`);
    return;
  }
  if (previous === tab) return;
  // The entry being left must name its page, or Back would land on it and show nothing new (the app opened at "/").
  if (window.location.hash.slice(1).split('?')[0] !== previous) {
    window.history.replaceState(window.history.state, '', `#${previous}`);
  }
  window.history.pushState(null, '', `#${tab}`);
}
