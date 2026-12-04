import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Gives an open dialog its own history entry, so browser Back closes it and stays on the page. Returns the close to use
 * for the dialog's own controls: it takes the entry back out, however the dialog was closed.
 */
export function useDialogHistory(open: boolean, onClose: () => void): () => void {
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    if (!window.history.state?.dialog) window.history.pushState({ dialog: true }, '', window.location.href);
    const handleBack = () => onCloseRef.current();
    window.addEventListener('popstate', handleBack);
    return () => window.removeEventListener('popstate', handleBack);
  }, [open]);
  return useCallback(() => {
    const ownsEntry = window.history.state?.dialog;
    onCloseRef.current();
    if (ownsEntry) window.history.back();
  }, []);
}
