'use client';

import React from 'react';
import type { AccountSummary } from '../services/api';
import type { HeaderAccountStatus as HeaderAccountStatusType, HeaderSessionStatus } from './Header';
import { authPageHrefForTab } from '../utils/postAuthRedirect';
import { DESKTOP_MODE } from '@/desktop/desktopMode';

export interface HeaderAccountStatusProps {
  activeTab?: string;
  email?: string;
  sessionStatus?: HeaderSessionStatus;
  accountStatus: HeaderAccountStatusType;
  connectedAccount?: AccountSummary;
  onDisconnect?: () => void;
}

/** The signed-in email, shortened to the header's width budget; the full address is its tooltip. */
const SignedInEmail: React.FC<{ email?: string }> = ({ email }) =>
  email ? (
    <span className="max-w-[5rem] truncate text-caption text-on-surface-variant" title={email}>
      {email}
    </span>
  ) : null;

interface ConnectedViewProps {
  email?: string;
  accountUsername?: string;
  onDisconnect?: () => void;
}

/** Signed in with a connected Chess.com account. */
const ConnectedView: React.FC<ConnectedViewProps> = ({ email, accountUsername, onDisconnect }) => (
  <div className="items-center space-x-2 hidden md:flex">
    {/* Username stacked over its connection label so the header fits the full desktop nav at 1280px. */}
    <div className="flex flex-col justify-center px-3 py-0.5 bg-surface-container border border-outline-variant rounded text-caption text-on-surface-variant leading-tight">
      <div className="flex items-center space-x-2">
        <span className="w-2 h-2 rounded-full bg-secondary" />
        {/* Chess.com usernames run to 25 characters; cap them so the account area keeps its width budget. */}
        <span className="max-w-[6.5rem] truncate text-on-surface font-semibold" title={accountUsername}>
          {accountUsername}
        </span>
      </div>
      <span className="text-secondary text-caption">Chess.com Connected</span>
    </div>
    <SignedInEmail email={email} />
    {onDisconnect && (
      <button
        type="button"
        onClick={onDisconnect}
        title="Sign out"
        className="px-2.5 py-1 bg-surface-container-high hover:bg-surface-bright text-caption rounded text-on-surface border border-outline-variant transition cursor-pointer"
      >
        Sign out
      </button>
    )}
  </div>
);

interface UnconnectedViewProps {
  email?: string;
  activeTab?: string;
  sessionStatus?: HeaderSessionStatus;
  accountConnectionLabel: string;
  onDisconnect?: () => void;
}

const UnconnectedView: React.FC<UnconnectedViewProps> = ({
  email,
  activeTab,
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
      <div className="max-w-[11rem] px-3 py-0.5 bg-surface-container border border-outline-variant rounded text-caption leading-tight text-outline">
        {accountConnectionLabel}
      </div>
    ) : sessionStatus === 'unauthenticated' ? (
      <span className="text-outline text-caption hidden sm:inline">
        Not Connected
      </span>
    ) : null}
    {sessionStatus === 'authenticated' && <SignedInEmail email={email} />}
    {sessionStatus === 'authenticated' && onDisconnect && (
      <button
        type="button"
        onClick={onDisconnect}
        title="Sign out"
        className="px-2.5 py-1 bg-surface-container-high hover:bg-surface-bright text-caption rounded text-on-surface border border-outline-variant transition cursor-pointer"
      >
        Sign out
      </button>
    )}
    {/* An unknown session (backend unreachable) must still offer a way in; /login surfaces the failure itself. */}
    {!DESKTOP_MODE && (sessionStatus === 'unauthenticated' || sessionStatus === 'error') && (
      <div className="flex items-center space-x-2">
        <a
          href={authPageHrefForTab('/login', activeTab)}
          className="px-3 py-1 bg-primary-container hover:bg-primary text-on-primary-container text-caption font-bold rounded transition cursor-pointer text-center"
        >
          Sign In
        </a>
        <a
          href={authPageHrefForTab('/register', activeTab)}
          className="px-2.5 py-1 text-primary hover:text-white text-caption transition text-center"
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

export const HeaderAccountStatus: React.FC<HeaderAccountStatusProps> = (props) => {
  const { activeTab, sessionStatus, accountStatus, connectedAccount } = props;
  // The desktop build has one local user, always signed in: no address to show, nothing to sign out of or in to.
  const email = DESKTOP_MODE ? undefined : props.email;
  const onDisconnect = DESKTOP_MODE ? undefined : props.onDisconnect;
  // A signed-out visitor with a stored guest username gets the plain signed-out header: the full desktop nav
  // leaves no room for a guest pill beside Sign In and Register at 1280px.
  if (sessionStatus === 'authenticated' && connectedAccount) {
    return <ConnectedView email={email} accountUsername={connectedAccount.username} onDisconnect={onDisconnect} />;
  }

  return (
    <UnconnectedView
      email={email}
      activeTab={activeTab}
      sessionStatus={sessionStatus}
      accountConnectionLabel={getAccountConnectionLabel(accountStatus)}
      onDisconnect={onDisconnect}
    />
  );
};
