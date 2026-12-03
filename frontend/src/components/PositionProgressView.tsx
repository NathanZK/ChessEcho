'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { authPageHrefForTab } from '@/utils/postAuthRedirect';
import { ProgressChart } from './PositionProgressChart';
import { positionReport, type ProgressReport } from './progressReports';
import { fetchPositionProgress, type SessionState } from '../services/api';

interface ReportViewProps {
  /** Must be stable (useCallback): a new function is a new request. */
  load: () => Promise<ProgressReport>;
  title: string;
  subtitle: string;
  /** What is loading, in the loading and failure lines. */
  subject: string;
  sessionStatus: SessionState['status'];
  hasAccount: boolean;
  backLabel?: string;
  ecoCode?: string | null;
  onBack?: () => void;
  onClose?: () => void;
}

export interface PositionProgressViewProps
  extends Pick<ReportViewProps, 'sessionStatus' | 'backLabel' | 'ecoCode' | 'onBack' | 'onClose'> {
  positionId: string;
  playerColor: 'WHITE' | 'BLACK';
  minEvalLoss: number;
  accountId?: string;
  openingName?: string | null;
}

type LoadState =
  | { load: ReportViewProps['load']; status: 'loading' }
  | { load: ReportViewProps['load']; status: 'loaded'; report: ProgressReport }
  | { load: ReportViewProps['load']; status: 'error' };

const CARD = 'rounded-xl border border-outline-variant bg-surface-container-low';

function BaselineSummary({ baseline, noBaselineText }: Pick<ProgressReport, 'baseline' | 'noBaselineText'>) {
  return (
    <div className={`${CARD} p-4 sm:p-5 shadow-sm`}>
      <h2 className="text-caption font-semibold uppercase tracking-wide text-on-surface-variant flex items-center gap-1.5">
        <span className="material-symbols-outlined text-body text-outline" aria-hidden="true">history</span>
        Historical baseline
      </h2>
      {baseline === null ? (
        <p className="mt-2 text-caption text-outline">{noBaselineText}</p>
      ) : (
        <>
          <p className="mt-2 text-caption text-on-surface-variant">{baseline.countText}</p>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-caption">
            {baseline.metrics.map((metric) => <Metric key={metric.name} {...metric} />)}
          </dl>
          <p className="mt-3 text-caption text-outline">{baseline.dateText}</p>
        </>
      )}
    </div>
  );
}

function Metric({ name, value, tone }: { name: string; value: string; tone: string }) {
  return (
    <div className="p-2.5 rounded-lg bg-surface-container-lowest border border-outline-variant">
      <dt className="text-outline text-caption">{name}</dt>
      <dd data-mono className={`mt-1 text-emphasis font-bold ${tone}`}>{value}</dd>
    </div>
  );
}

function LatestIntervalSummary({ latest }: { latest: ProgressReport['latest'] }) {
  return (
    <section aria-labelledby="latest-interval-heading" className={`${CARD} p-4 sm:p-5 shadow-sm`}>
      <h2
        id="latest-interval-heading"
        className="text-caption font-semibold uppercase tracking-wide text-on-surface-variant flex items-center gap-1.5"
      >
        <span className="material-symbols-outlined text-body text-outline" aria-hidden="true">update</span>
        Latest measured interval
      </h2>
      {latest === null ? (
        <p className="mt-2 text-caption text-outline">No measured interval data yet.</p>
      ) : (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-caption">
            {latest.metrics.map((metric) => <Metric key={metric.name} {...metric} />)}
            {latest.facts.map((fact) => (
              <div key={fact.name} className="p-2.5 rounded-lg bg-surface-container-lowest border border-outline-variant">
                <dt className="text-outline text-caption">{fact.name}</dt>
                <dd className="mt-1 font-semibold text-on-surface">{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-caption text-outline">{latest.dateText}</p>
        </>
      )}
    </section>
  );
}

function ReportBody({ report }: { report: ProgressReport }) {
  return (
    <div className="space-y-5">
      {/* Progress Assessment Card */}
      <div className="rounded-xl border-l-4 border-l-amber-accent border border-outline-variant bg-surface-container-low p-5 shadow-sm space-y-2">
        <div className="flex items-center gap-2 text-amber-accent text-caption font-semibold uppercase tracking-wider">
          <span className="material-symbols-outlined text-emphasis" aria-hidden="true">schedule</span>
          <h2>Progress assessment</h2>
        </div>
        <p className="text-on-surface font-sans text-body leading-relaxed">{report.assessment}</p>
      </div>

      {report.intervalNote !== null && (
        <p className={`${CARD} p-4 text-caption text-on-surface-variant`} data-testid="progress-current-interval-state">
          {report.intervalNote}
        </p>
      )}

      {/* Baseline vs Latest Interval */}
      <div className="grid gap-4 sm:grid-cols-2">
        <BaselineSummary baseline={report.baseline} noBaselineText={report.noBaselineText} />
        <LatestIntervalSummary latest={report.latest} />
      </div>

      {report.undatedNote !== null && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-caption text-amber-400">
          {report.undatedNote}
        </p>
      )}

      {report.latest === null && (
        <p className={`${CARD} p-5 text-caption text-on-surface-variant`}>No measured interval observations yet.</p>
      )}
      {report.measurements.length > 0 && (
        <ProgressChart points={report.measurements} series={report.series} title={report.chartTitle} />
      )}

      {/* Metric Change Cards */}
      {report.changes.length > 0 && (
        <dl className="grid gap-4 sm:grid-cols-2">
          {report.changes.map((change) => (
            <div key={change.name} className={`${CARD} p-4 shadow-sm`}>
              <dt className="text-caption font-semibold uppercase tracking-wide text-outline">{change.name}</dt>
              <dd data-mono className={`mt-2 text-section font-bold ${change.tone}`}>{change.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

/** The one progress dialog, for an exact position and for a cluster weakness. */
export function ProgressReportView({
  load,
  title,
  subtitle,
  subject,
  sessionStatus,
  hasAccount,
  backLabel = 'Back to weaknesses',
  ecoCode,
  onBack,
  onClose,
}: ReportViewProps) {
  const [loadState, setLoadState] = useState<LoadState | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const handleClose = React.useCallback(() => {
    if (onClose) {
      onClose();
    } else if (onBack) {
      onBack();
    }
  }, [onClose, onBack]);

  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = originalOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [handleClose]);

  const visibleLoadState = loadState?.load === load ? loadState : { status: 'loading' as const };

  useEffect(() => {
    if (sessionStatus !== 'authenticated' || !hasAccount) return;

    let isCurrentRequest = true;
    load()
      .then((report) => {
        if (isCurrentRequest) setLoadState({ load, status: 'loaded', report });
      })
      .catch(() => {
        if (isCurrentRequest) setLoadState({ load, status: 'error' });
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [load, hasAccount, retryToken, sessionStatus]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="progress-heading"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="w-[95vw] max-w-4xl max-h-[90vh] rounded-2xl border border-outline-variant bg-surface-container shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between p-4 sm:p-5 border-b border-outline-variant bg-surface-container-low shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary shrink-0">
              <span className="material-symbols-outlined text-page" aria-hidden="true">query_stats</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 id="progress-heading" className="text-section font-bold text-on-surface">
                  {title}
                </h2>
                {ecoCode && (
                  <span className="px-2 py-0.5 rounded-full bg-secondary/10 border border-secondary/20 text-secondary text-caption font-semibold">
                    ECO {ecoCode}
                  </span>
                )}
              </div>
              <p className="text-caption text-on-surface-variant mt-0.5">
                {subtitle}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-caption font-semibold text-outline hover:text-on-surface hover:bg-surface-container transition cursor-pointer"
            >
              <span className="material-symbols-outlined text-body" aria-hidden="true">arrow_back</span>
              <span>{backLabel}</span>
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close"
              className="p-1.5 rounded-lg text-outline hover:text-on-surface hover:bg-surface-container transition cursor-pointer"
            >
              <span className="material-symbols-outlined text-section" aria-hidden="true">close</span>
            </button>
          </div>
        </div>

        {/* Modal Scrollable Content */}
        <div className="overflow-y-auto p-4 sm:p-6 space-y-5 flex-1 min-h-0">
          {sessionStatus === 'loading' && (
            <p role="status" className="rounded-xl border border-outline-variant bg-surface-container-low p-5 text-caption text-on-surface-variant">
              Checking sign-in…
            </p>
          )}

          {sessionStatus === 'error' && (
            <p role="alert" className="rounded-xl border border-error-container bg-error-container/20 p-5 text-caption text-error">
              Unable to verify sign-in. Refresh the page and try again.
            </p>
          )}

          {sessionStatus === 'unauthenticated' && (
            <div className="rounded-xl border border-outline-variant bg-surface-container-low p-6 text-center space-y-3">
              <h3 className="text-emphasis font-bold text-on-surface font-sans">Sign in to view progress</h3>
              <p className="text-caption text-on-surface-variant">
                Position progress is private to your account.
              </p>
              <a
                href={authPageHrefForTab('/login', 'weakness-analysis')}
                className="inline-flex px-4 py-2 bg-primary hover:bg-primary-container text-on-primary-container text-caption font-bold rounded-xl border border-outline-variant transition"
              >
                Sign in
              </a>
            </div>
          )}

          {sessionStatus === 'authenticated' && !hasAccount && (
            <p role="status" className="rounded-xl border border-outline-variant bg-surface-container-low p-5 text-caption text-on-surface-variant">
              Connect a Chess.com account to view position progress.
            </p>
          )}

          {sessionStatus === 'authenticated' && hasAccount && visibleLoadState.status === 'loading' && (
            <p role="status" className="rounded-xl border border-outline-variant bg-surface-container-low p-5 text-caption text-on-surface-variant">
              Loading {subject}…
            </p>
          )}

          {sessionStatus === 'authenticated' && hasAccount && visibleLoadState.status === 'error' && (
            <div role="alert" className="rounded-xl border border-error-container bg-surface-container-low p-5 text-center space-y-3">
              <p className="text-caption text-error">We couldn&apos;t load {subject}. Please try again.</p>
              <button
                type="button"
                onClick={() => {
                  setLoadState({ load, status: 'loading' });
                  setRetryToken((token) => token + 1);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-surface-container-high hover:bg-surface-bright text-on-surface text-caption font-bold rounded-xl border border-outline-variant transition cursor-pointer"
              >
                <span className="material-symbols-outlined text-body" aria-hidden="true">refresh</span>
                <span>Retry</span>
              </button>
            </div>
          )}

          {sessionStatus === 'authenticated' && hasAccount && visibleLoadState.status === 'loaded' && (
            <ReportBody report={visibleLoadState.report} />
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex items-center justify-between p-4 border-t border-outline-variant bg-surface-container-low shrink-0 text-caption">
          <span className="text-outline">Sync: Live data from indexed personal encounters</span>
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 bg-surface-container hover:bg-surface-container-high text-on-surface font-semibold rounded-xl border border-outline-variant transition cursor-pointer"
          >
            Close Window
          </button>
        </div>
      </div>
    </div>
  );
}

export function PositionProgressView({
  positionId,
  playerColor,
  minEvalLoss,
  accountId,
  ...view
}: PositionProgressViewProps) {
  const load = useCallback(
    () =>
      fetchPositionProgress(positionId, playerColor, accountId, minEvalLoss).then((progress) =>
        positionReport(progress, minEvalLoss),
      ),
    [positionId, playerColor, accountId, minEvalLoss],
  );
  return (
    <ProgressReportView
      {...view}
      load={load}
      hasAccount={Boolean(accountId)}
      title="Position Progress"
      subtitle={`Your ${playerColor.toLowerCase()}-side history at this exact position.`}
      subject="position progress"
    />
  );
}
