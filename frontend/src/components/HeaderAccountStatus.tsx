'use client';

import React from 'react';
import type { AccountSummary } from '../services/api';
import type { HeaderAccountStatus as HeaderAccountStatusType, HeaderSessionStatus } from './Header';

export interface HeaderAccountStatusProps {
  sessionStatus?: HeaderSessionStatus;
  accountStatus: HeaderAccountStatusType;
  connectedAccount?: AccountSummary;
  onDisconnect?: () => void;
}

interface ConnectedViewProps {
  accountUsername?: string;
  onDisconnect?: () => void;
}

/** Signed in with a connected Chess.com account. */
const ConnectedView: React.FC<ConnectedViewProps> = ({ accountUsername, onDisconnect }) => (
  <div className="items-center space-x-2 hidden md:flex">
    {/* Username stacked over its connection label so the header fits the full desktop nav at 1280px. */}
    <div className="flex flex-col justify-center px-3 py-0.5 bg-surface-container border border-outline-variant rounded text-xs font-mono text-on-surface-variant leading-tight">
      <div className="flex items-center space-x-2">
        <span className="w-2 h-2 rounded-full bg-secondary" />
        {/* Chess.com usernames run to 25 characters; cap them so the account area keeps its width budget. */}
        <span className="max-w-[9rem] truncate text-on-surface font-semibold" title={accountUsername}>
          {accountUsername}
        </span>
      </div>
      <span className="text-secondary text-[11px]">Chess.com Connected</span>
    </div>
    {onDisconnect && (
      <button
        type="button"
        onClick={onDisconnect}
        title="Sign out"
        className="px-2.5 py-1 bg-surface-container-high hover:bg-surface-bright text-xs font-mono rounded text-on-surface border border-outline-variant transition cursor-pointer"
      >
        Sign out
      </button>
    )}
  </div>
);

interface UnconnectedViewProps {
  sessionStatus?: HeaderSessionStatus;
  accountConnectionLabel: string;
  onDisconnect?: () => void;
}

const UnconnectedView: React.FC<UnconnectedViewProps> = ({
  sessionStatus,
  accountConnectionLabel,
  onDisconnect,
}) => (
  <div
    className={`items-center space-x-2 ${
      sessionStatus === 'authenticated' ? 'hidden md:flex' : 'flex'
    }`}
  >
    {sessionStatus === 'authenticated' ? (
      <div className="max-w-[11rem] px-3 py-0.5 bg-surface-container border border-outline-variant rounded text-[11px] leading-tight font-mono text-outline">
        {accountConnectionLabel}
      </div>
    ) : sessionStatus === 'unauthenticated' ? (
      <span className="text-outline text-xs font-mono hidden sm:inline">
        Not Connected
      </span>
    ) : null}
    {sessionStatus === 'authenticated' && onDisconnect && (
      <button
        type="button"
        onClick={onDisconnect}
        title="Sign out"
        className="px-2.5 py-1 bg-surface-container-high hover:bg-surface-bright text-xs font-mono rounded text-on-surface border border-outline-variant transition cursor-pointer"
      >
        Sign out
      </button>
    )}
    {/* An unknown session (backend unreachable) must still offer a way in; /login surfaces the failure itself. */}
    {(sessionStatus === 'unauthenticated' || sessionStatus === 'error') && (
      <div className="flex items-center space-x-2">
        <a
          href="/login"
          className="px-3 py-1 bg-primary-container hover:bg-primary text-on-primary-container text-xs font-mono font-bold rounded transition cursor-pointer text-center"
        >
          Sign In
        </a>
        <a
          href="/register"
          className="px-2.5 py-1 text-primary hover:text-white text-xs font-mono transition text-center"
        >
          Register
        </a>
      </div>
    )}
  </div>
);

function getAccountConnectionLabel(status: HeaderAccountStatusType): string {
  switch (status) {
    case 'unconnected':
      return 'No Chess.com account connected';
    case 'loading':
      return 'Checking Chess.com connection';
    case 'error':
      return 'Unable to load Chess.com connection';
    default:
      return 'Connected Chess.com account unavailable';
  }
}

export const HeaderAccountStatus: React.FC<HeaderAccountStatusProps> = ({
  sessionStatus,
  accountStatus,
  connectedAccount,
  onDisconnect,
}) => {
  // A signed-out visitor with a stored guest username gets the plain signed-out header: the full desktop nav
  // leaves no room for a guest pill beside Sign In and Register at 1280px.
  if (sessionStatus === 'authenticated' && connectedAccount) {
    return <ConnectedView accountUsername={connectedAccount.username} onDisconnect={onDisconnect} />;
  }

  return (
    <UnconnectedView
      sessionStatus={sessionStatus}
      accountConnectionLabel={getAccountConnectionLabel(accountStatus)}
      onDisconnect={onDisconnect}
    />
  );
};
