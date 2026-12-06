import React, { useState, useSyncExternalStore } from 'react';
import {
  associateAccount,
  fetchAccounts,
  fetchCurrentSession,
  disconnectAccount,
  DisconnectAccountError,
  logout as apiLogout,
  onUnauthorizedResponse,
  type AccountSummary,
  type SessionState,
} from '@/services/api';
import {
  ACCOUNT_KEY,
  activeAccountStore,
  activeUsernameStore,
  clearAuthenticatedAccountState,
  activeJobStore,
  keepRunningImport,
  clearPersonalAddressState,
  reconcileSessionStorageOwner,
} from '@/utils/browserStores';
import type { AccountConnectionStatus } from '@/components/ImportGamesView';
import { errorMessageOf } from '@/utils/errorMessage';
import { isDemo, reportDemoUnsupported } from '@/demo/demoMode';
import { DESKTOP_MODE } from '@/desktop/desktopMode';

export type AuthBroadcastMessage = { type: 'LOGOUT' };

/** Why the app is in guest mode without the user having asked for it. */
export type SessionNotice = 'expired';

export type UseAccountSessionOptions = {
  onClearAccountState?: () => void;
};

export function useAccountSession(options?: UseAccountSessionOptions) {
  const optionsRef = React.useRef(options);
  React.useLayoutEffect(() => {
    optionsRef.current = options;
  });

  const activeUsername = useSyncExternalStore(
    activeUsernameStore.subscribe,
    activeUsernameStore.getSnapshot,
    activeUsernameStore.getServerSnapshot
  );
  const activeAccount = useSyncExternalStore(
    activeAccountStore.subscribe,
    activeAccountStore.getSnapshot,
    activeAccountStore.getServerSnapshot
  );
  const activeAccountId = activeAccount?.id;

  const [sessionStatus, setSessionStatusState] = useState<SessionState['status']>('loading');
  const sessionStatusRef = React.useRef<SessionState['status']>('loading');
  const setSessionStatus = React.useCallback((status: SessionState['status']) => {
    sessionStatusRef.current = status;
    setSessionStatusState(status);
  }, []);
  const [sessionUserId, setSessionUserId] = useState<string | undefined>();
  const [sessionEmail, setSessionEmail] = useState<string | undefined>();
  const [sessionNotice, setSessionNotice] = useState<SessionNotice | undefined>();
  const [accountStatus, setAccountStatus] = useState<AccountConnectionStatus>('loading');
  const [accountError, setAccountError] = useState<string | undefined>(undefined);
  const [disconnectError, setDisconnectError] = useState<string | undefined>(undefined);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [justDisconnected, setJustDisconnected] = useState(false);

  const accountOwnerIdRef = React.useRef<string | undefined>(undefined);
  const accountRequestVersionRef = React.useRef(0);
  const accountContextMountedRef = React.useRef(true);
  const [sessionGate] = useState(() => {
    let resolveGate!: (open: boolean) => void;
    const promise = new Promise<boolean>((res) => {
      resolveGate = res;
    });
    return { promise, resolve: resolveGate };
  });

  const sessionGateOpen = sessionStatus !== 'loading';

  const clearAccountUiState = React.useCallback(() => {
    activeUsernameStore.set(undefined);
    activeAccountStore.set(undefined);
    setAccountStatus('unconnected');
    optionsRef.current?.onClearAccountState?.();
  }, []);

  const loadOwnedAccounts = React.useCallback(
    async (
      userId: string,
      isCurrent: () => boolean = () => true,
      preferredAccountId?: string
    ) => {
      const requestVersion = ++accountRequestVersionRef.current;
      accountOwnerIdRef.current = userId;
      setAccountStatus('loading');
      setAccountError(undefined);
      const requestIsCurrent = () =>
        isCurrent() &&
        accountRequestVersionRef.current === requestVersion &&
        accountOwnerIdRef.current === userId;
      try {
        const accounts = await fetchAccounts();
        if (!requestIsCurrent()) return;
        if (accounts.length === 0) {
          clearAuthenticatedAccountState();
          clearAccountUiState();
          setAccountStatus('unconnected');
          return;
        }
        const current = activeAccountStore.getSnapshot();
        const selected = current && accounts.some((account) => account.id === current.id)
          ? current
          : accounts.find((account) => account.id === preferredAccountId) ?? accounts[0];
        activeAccountStore.set(selected);
        activeUsernameStore.set(selected.username);
        setAccountStatus('connected');
      } catch (error: unknown) {
        if (!requestIsCurrent()) return;
        clearAuthenticatedAccountState();
        clearAccountUiState();
        setAccountStatus('error');
        setAccountError(errorMessageOf(error) || 'Please retry account loading.');
      } finally {
        if (requestIsCurrent()) sessionGate.resolve(true);
      }
    },
    [clearAccountUiState, sessionGate]
  );

  const retryAccountLoad = React.useCallback(() => {
    const userId = accountOwnerIdRef.current;
    if (userId) void loadOwnedAccounts(userId);
  }, [loadOwnedAccounts]);

  const connectChessAccount = React.useCallback(
    async (username: string): Promise<AccountSummary> => {
      const userId = accountOwnerIdRef.current;
      if (!accountContextMountedRef.current || !userId || accountStatus === 'loading' || accountStatus === 'error') {
        throw new Error('Your authenticated account is not ready. Retry account loading.');
      }
      const requestVersion = accountRequestVersionRef.current;
      const account = await associateAccount('CHESS_COM', username);
      if (
        !accountContextMountedRef.current ||
        accountRequestVersionRef.current !== requestVersion ||
        accountOwnerIdRef.current !== userId
      ) {
        throw new Error('Your session changed before the account could be selected. Please try again.');
      }
      activeAccountStore.set(account);
      activeUsernameStore.set(account.username);
      setAccountStatus('connected');
      setAccountError(undefined);
      setJustDisconnected(false);
      return account;
    },
    [accountStatus]
  );

  const reconcileSessionIdentity = React.useCallback(
    (userId: string | undefined) => {
      return reconcileSessionStorageOwner(userId);
    },
    []
  );

  const handleDisconnect = React.useCallback(async () => {
    const accountId = activeAccountStore.getSnapshot()?.id;
    if (!accountId) {
      setDisconnectError('No connected Chess.com account is selected.');
      return;
    }
    const requestVersion = accountRequestVersionRef.current;
    const ownerId = accountOwnerIdRef.current;
    setDisconnectError(undefined);
    setIsDisconnecting(true);
    try {
      await disconnectAccount(accountId);
    } catch (error: unknown) {
      const requestIsCurrent =
        accountRequestVersionRef.current === requestVersion &&
        accountOwnerIdRef.current === ownerId &&
        activeAccountStore.getSnapshot()?.id === accountId;
      if (!requestIsCurrent) return;

      setDisconnectError(errorMessageOf(error) || 'Failed to disconnect Chess.com account.');
      if (error instanceof DisconnectAccountError && error.status === 404 && ownerId) {
        clearAccountUiState();
        await loadOwnedAccounts(ownerId, () => accountContextMountedRef.current, accountId);
      }
      return;
    } finally {
      setIsDisconnecting(false);
    }

    if (
      accountRequestVersionRef.current !== requestVersion ||
      accountOwnerIdRef.current !== ownerId ||
      activeAccountStore.getSnapshot()?.id !== accountId
    ) {
      return;
    }
    setDisconnectError(undefined);
    setJustDisconnected(true);
    keepRunningImport();
    clearAccountUiState();
  }, [clearAccountUiState, loadOwnedAccounts]);

  const clearSessionState = React.useCallback(() => {
    setSessionUserId(undefined);
    setSessionEmail(undefined);
    clearPersonalAddressState();
    accountRequestVersionRef.current++;
    accountOwnerIdRef.current = undefined;
    setAccountStatus('unconnected');
    setAccountError(undefined);
    reconcileSessionIdentity(undefined);
    // Not left to the reconcile above: a sign-out in another tab has already removed what it compares against.
    activeJobStore.set(null);
    clearAccountUiState();
    setDisconnectError(undefined);
    setJustDisconnected(false);
  }, [clearAccountUiState, reconcileSessionIdentity]);

  const handleLogout = React.useCallback(() => {
    // The demo stays signed in to its sample account (#890).
    if (isDemo) {
      reportDemoUnsupported();
      return;
    }
    clearSessionState();
    setSessionNotice(undefined);
    setSessionStatus('unauthenticated');
    sessionGate.resolve(true);
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      try {
        const channel = new BroadcastChannel('chessprobe_auth');
        channel.postMessage({ type: 'LOGOUT' } satisfies AuthBroadcastMessage);
        channel.close();
      } catch {
        // Safe fallback in restricted or sandboxed environments
      }
    }
    void apiLogout();
  }, [clearSessionState, sessionGate, setSessionStatus]);

  const handleSetUsername = React.useCallback((user: string | undefined) => {
    activeUsernameStore.set(user);
  }, []);

  React.useEffect(() => {
    let active = true;
    accountContextMountedRef.current = true;
    Promise.resolve(fetchCurrentSession()).then(async (state) => {
      if (!active || !state) return;
      setSessionStatus(state.status);
      setSessionUserId(state.status === 'authenticated' ? state.userId : undefined);
      setSessionEmail(state.status === 'authenticated' ? state.email : undefined);
      if (state.status === 'unauthenticated') {
        accountRequestVersionRef.current++;
        accountOwnerIdRef.current = undefined;
        setAccountStatus('unconnected');
        setAccountError(undefined);
        reconcileSessionIdentity(undefined);
        sessionGate.resolve(true);
      } else if (state.status === 'authenticated') {
        if (!reconcileSessionIdentity(state.userId)) {
          accountRequestVersionRef.current++;
          accountOwnerIdRef.current = undefined;
          setAccountStatus('error');
          setAccountError('Unable to verify the authenticated user. Refresh the page and sign in again.');
          sessionGate.resolve(true);
          return;
        }
        if (state.userId) await loadOwnedAccounts(state.userId, () => active);
      } else {
        accountRequestVersionRef.current++;
        accountOwnerIdRef.current = undefined;
        setAccountStatus('unconnected');
        setAccountError(undefined);
        reconcileSessionIdentity(undefined);
        sessionGate.resolve(true);
      }
    });
    return () => {
      active = false;
      accountContextMountedRef.current = false;
    };
  }, [loadOwnedAccounts, reconcileSessionIdentity, sessionGate, setSessionStatus]);

  // A 401 on a data request made while signed in is an ended session. A guest's 401s and a deliberate sign-out
  // (which has already left 'authenticated') never reach the notice. The desktop build has nobody to sign in again:
  // it asks for the session once more, which its backend re-issues, and only a failure there is shown, as an error.
  const sessionRecoveryRef = React.useRef(false);
  React.useEffect(
    () =>
      onUnauthorizedResponse(() => {
        if (sessionStatusRef.current !== 'authenticated') return;
        if (DESKTOP_MODE) {
          if (sessionRecoveryRef.current) return;
          sessionRecoveryRef.current = true;
          void fetchCurrentSession().then((state) => {
            sessionRecoveryRef.current = false;
            if (state.status !== 'authenticated' && sessionStatusRef.current === 'authenticated') setSessionStatus('error');
          });
          return;
        }
        clearSessionState();
        setSessionStatus('unauthenticated');
        setSessionNotice('expired');
        sessionGate.resolve(true);
      }),
    [clearSessionState, sessionGate, setSessionStatus]
  );

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
      return;
    }
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('chessprobe_auth');
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const data = event.data as Partial<AuthBroadcastMessage> | null;
        if (data && typeof data === 'object' && data.type === 'LOGOUT') {
          clearSessionState();
          setSessionNotice(undefined);
          setSessionStatus('unauthenticated');
          sessionGate.resolve(true);
        }
      };
    } catch {
      // BroadcastChannel unavailable in sandbox
    }
    return () => {
      try {
        channel?.close();
      } catch {
        // ignore close errors
      }
    };
  }, [clearSessionState, sessionGate, setSessionStatus]);

  // Another tab changed the stored account (a Disconnect, a reconnect, or a failed read there): this tab reads its
  // accounts again, so it shows the no-account state or the account, never half of each. Storage events come only
  // from other tabs; a sign-out there is handled by the LOGOUT message.
  React.useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      const userId = accountOwnerIdRef.current;
      if (event.key === ACCOUNT_KEY && userId && sessionStatusRef.current === 'authenticated') void loadOwnedAccounts(userId);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [loadOwnedAccounts]);

  const connectedAccount =
    sessionStatus === 'authenticated' && accountStatus === 'connected' ? activeAccount : undefined;
  const displayedUsername =
    connectedAccount?.username ?? (sessionStatus === 'unauthenticated' ? activeUsername : undefined);
  const weaknessDisplayUsername =
    sessionStatus === 'authenticated' ? connectedAccount?.username : activeUsername;

  return {
    sessionStatus,
    sessionUserId,
    sessionEmail,
    sessionNotice,
    dismissSessionNotice: () => setSessionNotice(undefined),
    accountStatus,
    accountError,
    disconnectError,
    justDisconnected,
    isDisconnecting,
    activeAccount,
    activeAccountId,
    activeUsername,
    connectedAccount,
    displayedUsername,
    weaknessDisplayUsername,
    sessionGateOpen,
    sessionGatePromise: sessionGate.promise,
    loadOwnedAccounts,
    retryAccountLoad,
    connectChessAccount,
    handleDisconnect,
    handleLogout,
    handleSetUsername,
    clearAccountUiState,
    clearSessionState,
  };
}
