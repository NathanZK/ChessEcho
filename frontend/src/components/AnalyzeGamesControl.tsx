import React from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import type { AccountAnalysisControl } from '@/hooks/useAccountAnalysis';

export type AnalysisPage = 'library' | 'analysis';

const NOT_ANALYSED: Record<AnalysisPage, string> = {
  library: 'Your games need analysing before weaknesses can be found.',
  analysis: "Your games haven't been analysed yet.",
};

/** Whether there is nothing for the page to list yet, so the control stands in for its content. */
export function replacesContent(analysis: AccountAnalysisControl | undefined, page: AnalysisPage): boolean {
  const state = analysis?.status?.state;
  return state === 'NOT_ANALYSED' || (state === 'NO_GAMES' && page === 'analysis');
}

/** What the control says and offers: nothing for an account that is fully analysed. */
function contentOf(analysis: AccountAnalysisControl, page: AnalysisPage): { message?: string; button?: string } | null {
  const { status, needsToken } = analysis;
  if (needsToken) return { button: 'Analyze my games' };
  switch (status?.state) {
    case 'NO_GAMES':
      return page === 'analysis' ? { message: 'Import your games to start.' } : null;
    case 'NOT_ANALYSED':
      return { message: NOT_ANALYSED[page], button: 'Analyze my games' };
    case 'RUNNING':
      return { message: `Analysing your games… ${status.positionsAnalysed ?? 0} of ${status.positionsTotal ?? 0} positions` };
    case 'STOPPED':
    case 'PARTLY_ANALYSED':
      return { message: 'Analysis stopped.', button: 'Continue' };
    case 'ANALYSED': {
      const count = status.newGamesSinceAnalysis ?? 0;
      if (count === 0) return null;
      return { message: `${count} new ${count === 1 ? 'game' : 'games'} since the last analysis.`, button: 'Analyze new games' };
    }
    default:
      return null;
  }
}

/** The one "Analyze my games" control of Exact-Position Analysis and the Weakness Library (flowchart 2.5). */
export function AnalyzeGamesControl({ analysis, page, onNavigateImport }: {
  analysis?: AccountAnalysisControl;
  page: AnalysisPage;
  onNavigateImport?: () => void;
}) {
  const content = analysis && contentOf(analysis, page);
  if (!analysis || !content) return null;
  const { message, button } = content;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-low p-4 text-body text-on-surface">
      {message && <p role="status">{message}</p>}
      {button && (
        <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={analysis.isStarting} onClick={analysis.start}>
          {button}
        </button>
      )}
      {analysis.status?.state === 'NO_GAMES' && (
        <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onNavigateImport}>
          Go to Import
        </button>
      )}
      {analysis.startError && <p role="alert" className="w-full text-caption text-error">{analysis.startError}</p>}
    </div>
  );
}
