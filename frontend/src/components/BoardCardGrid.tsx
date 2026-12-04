'use client';

import React, { useEffect, useRef } from 'react';
import { StatusBanner } from './StatusBanner';
import { authPageHref } from '@/utils/postAuthRedirect';

const PANEL = 'mx-auto max-w-lg space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-8 py-16 text-center shadow-xl';
const PANEL_BUTTON = 'inline-block rounded-xl border border-outline-variant bg-surface-container-high hover:bg-surface-bright px-4 py-2 text-caption font-bold text-on-surface transition cursor-pointer';

function Panel({ message, children, alert, testId }: { message: string; children: React.ReactNode; alert?: boolean; testId?: string }) {
  return (
    <div className={PANEL} role={alert ? 'alert' : undefined} data-testid={testId}>
      <p className="text-body font-medium text-on-surface-variant">{message}</p>
      <div className="flex justify-center gap-2">{children}</div>
    </div>
  );
}

function PanelButton({ label, onClick }: { label: string; onClick?: () => void }) {
  return (
    <button type="button" className={PANEL_BUTTON} onClick={onClick}>
      {label}
    </button>
  );
}

/** The state of a page that needs an account: signed out (with Sign in) or signed in with nothing connected. */
export function AccountNeeded({ signedOut, tab, onGoToImport }: { signedOut: boolean; tab: string; onGoToImport?: () => void }) {
  return (
    <Panel message={signedOut ? 'Sign in to see your positions.' : 'Connect your Chess.com account on the Import page to see your positions.'}>
      {signedOut && (
        <a className={PANEL_BUTTON} href={authPageHref('/login', `/#${tab}`)}>
          Sign in
        </a>
      )}
      <PanelButton label="Go to Import" onClick={onGoToImport} />
    </Panel>
  );
}

export interface BoardCardGridProps {
  loadingMessage: string;
  isLoading: boolean;
  failed: boolean;
  failureMessage?: string;
  onRetry?: () => void;
  isEmpty: boolean;
  emptyMessage: string;
  /** Offered on the empty state of a filtered list. */
  onClearFilters?: () => void;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMoreFailed: boolean;
  onLoadMore: () => void;
  testId?: string;
  children: React.ReactNode;
}

export const AUTO_LOAD_DELAY_MS = 600;

function LoadMore({ hasMore, isLoadingMore, loadMoreFailed, onLoadMore }: Pick<BoardCardGridProps, 'hasMore' | 'isLoadingMore' | 'loadMoreFailed' | 'onLoadMore'>) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const idle = hasMore && !isLoadingMore && !loadMoreFailed;

  // Positions load as you scroll. The pause lets someone aiming at the button press it before it goes away.
  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || !idle || !('IntersectionObserver' in window)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (entries[0]?.isIntersecting) timer = setTimeout(onLoadMore, AUTO_LOAD_DELAY_MS);
    }, { threshold: 0.1 });
    observer.observe(target);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [idle, onLoadMore]);

  return (
    <div ref={sentinelRef} data-testid="board-grid-sentinel" className="flex min-h-[50px] justify-center py-3">
      {isLoadingMore && <p role="status" className="text-caption text-on-surface-variant">Loading more positions…</p>}
      {loadMoreFailed && (
        <div role="alert" className="flex items-center gap-3 text-caption text-error">
          <span>We couldn&apos;t load more positions.</span>
          <PanelButton label="Retry" onClick={onLoadMore} />
        </div>
      )}
      {idle && <PanelButton label="Load more positions" onClick={onLoadMore} />}
    </div>
  );
}

/** The one grid of board cards, with its loading, error, empty and paging states. */
export function BoardCardGrid(props: BoardCardGridProps) {
  if (props.isLoading) return <StatusBanner variant="loading" message={props.loadingMessage} />;
  if (props.failed) {
    return (
      <Panel alert message={props.failureMessage ?? "We couldn't load your positions."}>
        <PanelButton label="Retry" onClick={props.onRetry} />
      </Panel>
    );
  }
  if (props.isEmpty) {
    return (
      <Panel testId="board-grid-empty" message={props.emptyMessage}>
        {props.onClearFilters && <PanelButton label="Clear filters" onClick={props.onClearFilters} />}
      </Panel>
    );
  }
  return (
    <div className="space-y-3">
      <div data-testid={props.testId} className="grid grid-cols-1 items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {props.children}
      </div>
      <LoadMore {...props} />
    </div>
  );
}
