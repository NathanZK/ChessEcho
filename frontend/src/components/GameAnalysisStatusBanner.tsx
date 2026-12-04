import React, { useEffect, useState } from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import type { useGameAnalysis } from '@/hooks/useGameAnalysis';

const BUSY = 'The engine is busy. Showing the moves evaluated so far. Try again in a few seconds.';

/** "Try again", enabled once the wait the server asked for has passed. */
export function RetryAfter({ ms, onRetry }: { ms: number; onRetry: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return (
    <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={!ready} onClick={onRetry}>
      Try again
    </button>
  );
}

function Banner({ message, children }: { message: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-outline-variant bg-surface-container-low p-3 text-caption text-on-surface">
      <p role="status">{message}</p>
      {children}
    </div>
  );
}

/** J04: the analysis progress as a bar beside its words; none while the move count is unknown. */
function ProgressBar({ done, total }: { done?: number | null; total?: number | null }) {
  if (!total) return null;
  return (
    <div
      role="progressbar"
      aria-label="Game analysis progress"
      aria-valuemin={0}
      aria-valuenow={done ?? 0}
      aria-valuemax={total}
      className="h-1.5 w-40 overflow-hidden rounded-full bg-surface-container-lowest"
    >
      <div className="h-full bg-primary transition-all duration-300" style={{ width: `${Math.min(100, ((done ?? 0) / total) * 100)}%` }} />
    </div>
  );
}

function Button({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onClick}>
      {label}
    </button>
  );
}

/** Where this game's analysis stands, and the one thing to press about it; nothing once every move is analysed. */
export function GameAnalysisStatusBanner({ analysis, notReadable, busy, startError, starting, start }: ReturnType<typeof useGameAnalysis>) {
  if (busy) {
    return (
      <Banner message={BUSY}>
        <RetryAfter ms={busy.retryAfterMs} onRetry={start} />
      </Banner>
    );
  }
  if (startError) {
    return (
      <Banner message={startError}>
        <Button label="Try again" onClick={start} />
      </Banner>
    );
  }
  if (notReadable) {
    return (
      <Banner message="Not analysed yet">
        <Button label="Analyze" onClick={start} />
      </Banner>
    );
  }
  if (!analysis) return <Banner message={starting ? 'Analysing your game…' : 'Loading the game…'} />;
  const progress = `${analysis.movesAnalysed ?? 0} of ${analysis.movesTotal ?? 0} moves`;
  switch (analysis.analysisStatus) {
    case 'WAITING':
      return <Banner message="Waiting…" />;
    case 'IN_PROGRESS':
      return (
        <Banner message={`Analysing your game… ${progress}`}>
          <ProgressBar done={analysis.movesAnalysed} total={analysis.movesTotal} />
        </Banner>
      );
    case 'PARTLY_ANALYZED':
      return (
        <Banner message={`Partly analysed · ${progress}`}>
          <Button label="Continue analysis" onClick={start} />
        </Banner>
      );
    case 'NOT_ANALYZED':
      return analysis.movesTotal === 0 ? (
        <Banner message="This game has no moves to analyse." />
      ) : (
        <Banner message="Not analysed yet">
          <Button label="Analyze" onClick={start} />
        </Banner>
      );
    default:
      return null;
  }
}
