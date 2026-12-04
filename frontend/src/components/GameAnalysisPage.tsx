'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft } from 'lucide-react';
import { BoardControls } from './BoardControls';
import { BOARD_CONTAINER_CLASS } from './boardPresentation';
import { MoveBoard } from './ChessBoardView';
import { EvalBar } from './EvalBar';
import { PracticeWorkspace } from './PracticeWorkspace';
import { GameAnalysisMovesPanel } from './GameAnalysisMovesPanel';
import { GameAnalysisSimilar, type ExpandedSections } from './GameAnalysisSimilar';
import { GameAnalysisStatusBanner } from './GameAnalysisStatusBanner';
import { useGameAnalysis } from '@/hooks/useGameAnalysis';
import { useMoveSelection, type MoveSelection } from '@/hooks/useMoveSelection';
import { useSimilarPositions, type SimilarMemory, type SimilarPositions } from '@/hooks/useSimilarPositions';
import type { AnalyzedPly, GameAnalysisResponse, SimilarPositionResult } from '@/services/api';
import { similarPrefsStore, type GameAnalysisReturnSnapshot } from '@/utils/browserStores';
import { applyMove, toWhitePerspective } from '@/utils/chessMove';
import { costliestPlies, gameLink, userSide } from '@/utils/gameAnalysisFilters';
import { classifyEvaluationLoss, EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
/** The most moves searched in the background for one game (F102). */
const MOST_SEARCHED = 10;
const TABS = [
  { id: 'moves', label: 'Moves' },
  { id: 'similar', label: 'Similar' },
] as const;
type Tab = (typeof TABS)[number]['id'];

export interface GameAnalysisPageProps {
  gameId: string;
  /** What to restore: the move, filters and open parts of an earlier visit, or the move a link names. */
  restore?: Partial<GameAnalysisReturnSnapshot>;
  startOnOpen?: boolean;
  startIfNotAnalysed?: boolean;
  accountId?: string;
  guestUsername?: string;
  /** The account's own name, for the side it played. */
  username?: string;
  ready: boolean;
  memory: SimilarMemory;
  /** The page is on screen: it owns the address and the arrow keys. */
  active: boolean;
  onSnapshot?: (snapshot: GameAnalysisReturnSnapshot) => void;
  onBack: () => void;
  onPracticeMistake?: (ply: AnalyzedPly, analysis: GameAnalysisResponse) => void;
  onPracticeSimilarPosition?: (match: SimilarPositionResult, analysis: GameAnalysisResponse, ply: AnalyzedPly) => void;
  onFindSimilar?: (fen: string, gameId: string) => void;
}

/** The listed move before or after the open one, which may itself be outside the list. */
function neighbour(listed: AnalyzedPly[], selected: number | null, delta: 1 | -1): AnalyzedPly | undefined {
  if (delta > 0) return listed.find((ply) => ply.plyNumber > (selected ?? 0));
  return [...listed].reverse().find((ply) => ply.plyNumber < (selected ?? Number.POSITIVE_INFINITY));
}

function useArrowKeys(active: boolean, step: (delta: 1 | -1) => void) {
  const stepRef = useRef(step);
  useEffect(() => {
    stepRef.current = step;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      // With a modifier the keys are the browser's (Back, Forward).
      if (event.metaKey || event.altKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return;
      if (event.key === 'ArrowLeft') stepRef.current(-1);
      else if (event.key === 'ArrowRight') stepRef.current(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}

/** Background search: once the analysis has stopped, for a game "Analyze" was pressed on (F102). */
function useBackgroundSearch(
  level: keyof typeof EVALUATION_LOSS_LOWER_BOUNDS_PAWNS | undefined,
  analysis: GameAnalysisResponse | null,
  yours: AnalyzedPly[],
  similar: SimilarPositions,
  counts: string
) {
  const finished = analysis?.analysisStatus === 'ANALYZED' || analysis?.analysisStatus === 'PARTLY_ANALYZED';
  const found = level && finished ? costliestPlies(yours, EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[level], MOST_SEARCHED) : null;
  const wanted = JSON.stringify(found?.searched.map((ply) => ply.preMoveFen) ?? []);
  const { search } = similar;
  useEffect(() => {
    const fens = JSON.parse(wanted) as string[];
    if (fens.length > 0) search(fens);
  }, [wanted, search, counts]);
  return found && found.qualifying > MOST_SEARCHED ? `Searching the ${MOST_SEARCHED} costliest of ${found.qualifying} moves` : null;
}

/** Tells the app what is open, and keeps the address naming it, so reload, links and ways back return here. */
function useRemembered(props: GameAnalysisPageProps, moves: MoveSelection, tab: Tab, expanded: ExpandedSections) {
  const { gameId, active, onSnapshot } = props;
  const { threshold, timingFilters, wholeGame, selected } = moves;
  useEffect(() => {
    onSnapshot?.({
      gameId,
      plyNumber: selected,
      evalLossThreshold: threshold,
      timingFilters,
      expandedSections: expanded,
      sidebarTab: tab,
      wholeGame,
    });
  }, [onSnapshot, gameId, selected, threshold, timingFilters, expanded, tab, wholeGame]);

  useEffect(() => {
    if (!active || window.location.hash.slice(1).split('?')[0] !== 'game-analysis') return;
    // Marked as the page's own, so a reload does not take it for a followed "Analyze" link.
    window.history.replaceState({ ...window.history.state, ownGame: gameId }, '', gameLink(gameId, selected));
  }, [active, gameId, selected]);
}

function Header({ analysis, newMoves, onBack }: { analysis: GameAnalysisResponse | null; newMoves: number; onBack: () => void }) {
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 min-h-8">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container hover:bg-surface-container-high text-caption text-on-surface transition cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-primary" />
          <span>Back to My Games</span>
        </button>
        <div className="text-caption text-on-surface-variant flex items-center gap-1.5">
          <span>Game Analysis</span>
          {analysis && (
            <>
              <span>/</span>
              <span className="text-primary font-semibold">
                {analysis.whiteUsername} vs {analysis.blackUsername} ({analysis.timeControl || 'Unknown'})
              </span>
            </>
          )}
        </div>
      </div>
      <div className="text-caption text-on-surface-variant" role="status">
        {newMoves > 0 && `${newMoves} new ${newMoves === 1 ? 'move' : 'moves'}`}
      </div>
    </>
  );
}

/** The large board of the open move: its squares marked, the best move on request, and the stepping toolbar. */
function AnalysisBoard({ ply, side, noun, canStep, onStep }: {
  ply: AnalyzedPly | null;
  side: 'WHITE' | 'BLACK';
  noun: string;
  canStep: { previous: boolean; next: boolean };
  onStep: (delta: 1 | -1) => void;
}) {
  const [flipped, setFlipped] = useState(false);
  const [showBest, setShowBest] = useState(false);
  const played = ply ? applyMove(ply.preMoveFen, ply.movePlayed) : null;
  const best = ply?.bestMove && showBest ? applyMove(ply.preMoveFen, ply.bestMove) : null;
  return (
    <>
      <div className={BOARD_CONTAINER_CLASS}>
        <MoveBoard
          fen={played?.fen ?? ply?.preMoveFen ?? START_FEN}
          orientation={(side === 'BLACK') !== flipped ? 'black' : 'white'}
          move={played}
          band={ply ? classifyEvaluationLoss(ply.evalLoss) : null}
          arrow={best}
        />
        <BoardControls
          onUndo={() => onStep(-1)}
          onRedo={() => onStep(1)}
          canUndo={canStep.previous}
          canRedo={canStep.next}
          onFlipBoard={() => setFlipped((value) => !value)}
          flipLabel="Flip board"
        />
      </div>
      <div className="flex flex-wrap items-center justify-between text-caption text-on-surface-variant/70 border-t border-outline-variant/60 pt-2 px-1">
        <span>&larr; Prev {noun} &bull; &rarr; Next {noun}</span>
        <button
          type="button"
          role="switch"
          aria-checked={showBest}
          onClick={() => setShowBest((value) => !value)}
          className={`font-semibold cursor-pointer ${showBest ? 'text-primary' : ''}`}
        >
          Show best move
        </button>
      </div>
    </>
  );
}

function PlyEvalBar({ ply }: { ply: AnalyzedPly | null }) {
  const evalCp = ply?.evalCp;
  const unknown = evalCp === null || evalCp === undefined;
  return <EvalBar evalCp={unknown ? 0 : toWhitePerspective(evalCp, ply?.playerColor ?? 'WHITE')} isUnknown={unknown} />;
}

function Tabs({ tab, onChange }: { tab: Tab; onChange: (tab: Tab) => void }) {
  return (
    <div role="tablist" aria-label="Analysis panel" className="flex gap-1 border-b border-outline-variant">
      {TABS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={tab === item.id}
          onClick={() => onChange(item.id)}
          className={`px-3 py-1.5 text-caption font-semibold cursor-pointer ${tab === item.id ? 'border-b-2 border-primary text-primary' : 'text-on-surface-variant'}`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** The open move's way to practice and to Similar Positions, offered only when there is one. */
function moveActions(props: GameAnalysisPageProps, analysis: GameAnalysisResponse | null, ply: AnalyzedPly | null) {
  if (!analysis || !ply) return {};
  const { onPracticeMistake, onFindSimilar, gameId } = props;
  return {
    onPractice: onPracticeMistake && (() => onPracticeMistake(ply, analysis)),
    onFindSimilar: onFindSimilar && (() => onFindSimilar(ply.preMoveFen, gameId)),
  };
}

/** One game on the practice workspace: the large board with the played move, and the "Moves" and "Similar" panel. */
export function GameAnalysisPage(props: GameAnalysisPageProps) {
  const { gameId, restore, accountId, guestUsername, memory, active } = props;
  const game = useGameAnalysis(gameId, {
    ready: props.ready,
    guestUsername,
    startOnOpen: props.startOnOpen,
    startIfNotAnalysed: props.startIfNotAnalysed,
    // Similar positions are then found at the level chosen now, once the analysis stops (F102).
    onStart: () => memory.levels.set(gameId, similarPrefsStore.getSnapshot().level),
  });
  const { analysis } = game;
  const prefs = useSyncExternalStore(similarPrefsStore.subscribe, similarPrefsStore.getSnapshot, similarPrefsStore.getServerSnapshot);
  const similar = useSimilarPositions({ gameId, accountId, guestUsername, memory, prefs });
  const side = userSide(analysis ?? {}, props.username);
  const moves = useMoveSelection(analysis, side, restore);
  const [tab, setTab] = useState<Tab>(restore?.sidebarTab ?? 'moves');
  const [expanded, setExpanded] = useState<ExpandedSections>(restore?.expandedSections ?? {});
  const searching = useBackgroundSearch(memory.levels.get(gameId), analysis, moves.yours, similar, `${prefs.structural} ${prefs.dynamic}`);
  useRemembered(props, moves, tab, expanded);

  const { selected } = moves;
  /** The reader's own choice of a move: its similar positions are found too. */
  const choose = (plyNumber: number) => {
    if (plyNumber !== selected) setExpanded({});
    moves.select(plyNumber);
    const chosen = analysis?.plies.find((candidate) => candidate.plyNumber === plyNumber);
    if (chosen?.playerColor === side) similar.search([chosen.preMoveFen]);
  };
  const previous = neighbour(moves.listed, selected, -1);
  const next = neighbour(moves.listed, selected, 1);
  const step = (delta: 1 | -1) => {
    const target = delta > 0 ? next : previous;
    if (target) choose(target.plyNumber);
  };
  useArrowKeys(active, step);

  // Off screen (practice was started here) the state is kept and nothing is drawn: the practice view owns the board.
  if (!active) return null;

  const ply = moves.active;
  return (
    <PracticeWorkspace
      scrollSidebar
      header={<Header analysis={analysis} newMoves={moves.newMoves} onBack={props.onBack} />}
      evalBar={<PlyEvalBar ply={ply} />}
      sidebar={
        <>
          <GameAnalysisStatusBanner {...game} />
          <Tabs tab={tab} onChange={setTab} />
          {tab === 'moves' ? (
            <GameAnalysisMovesPanel
              analysis={analysis}
              moves={moves}
              searching={searching}
              similarCounts={(candidate) => similar.countsFor(candidate.preMoveFen)}
              steps={{ previous, next, step }}
              onSelect={choose}
              {...moveActions(props, analysis, ply)}
            />
          ) : (
            <div role="tabpanel" aria-label="Similar">
              <GameAnalysisSimilar
                ply={ply}
                similar={similar}
                prefs={prefs}
                expanded={expanded}
                selector={accountId ?? guestUsername ?? ''}
                onExpandedChange={setExpanded}
                onPrefsChange={similarPrefsStore.set}
                onPractice={(match) => analysis && ply && props.onPracticeSimilarPosition?.(match, analysis, ply)}
              />
            </div>
          )}
        </>
      }
    >
      <AnalysisBoard
        ply={ply}
        side={side}
        noun={moves.wholeGame ? 'move' : 'mistake'}
        canStep={{ previous: Boolean(previous), next: Boolean(next) }}
        onStep={step}
      />
    </PracticeWorkspace>
  );
}
