import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameAnalysisView, type GameAnalysisViewProps } from '../components/GameAnalysisView';
import {
  AnalysisError,
  fetchGameAnalysis,
  fetchGames,
  fetchSimilarPositions,
  startGameAnalysis,
  type GameAnalysisResponse,
  type GamePageResponse,
  type GameSummary,
  type SimilarPositionsResponse,
} from '../services/api';
import { similarPrefsStore, storeAnalysisToken } from '../utils/browserStores';

vi.mock('../services/api', async (original) => ({
  ...(await original<typeof import('../services/api')>()),
  fetchGames: vi.fn(),
  fetchGameAnalysis: vi.fn(),
  startGameAnalysis: vi.fn(),
  fetchSimilarPositions: vi.fn(),
}));

const games = vi.mocked(fetchGames);
const read = vi.mocked(fetchGameAnalysis);
const start = vi.mocked(startGameAnalysis);
const similar = vi.mocked(fetchSimilarPositions);

const game = (over: Partial<GameSummary> = {}): GameSummary => ({
  id: 'g1',
  platformGameId: 'https://www.chess.com/game/live/1',
  timeControl: 'blitz',
  playedAt: '2026-11-09T18:00:00Z',
  result: 'LOSS',
  whiteUsername: 'Rival',
  blackUsername: 'Hero',
  pgn: '1. e4 e5',
  ...over,
});
const page = (content: GameSummary[]): GamePageResponse => ({ content, totalElements: content.length, totalPages: 1, number: 0, size: 50 });

const FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const ply = (plyNumber: number, movePlayed: string, evalLoss: number, over = {}) => ({
  plyNumber,
  movePlayed,
  playerColor: 'BLACK' as const,
  preMoveFen: FEN,
  bestMove: 'e5',
  evalCp: -120,
  evalLoss,
  decisionTimeMs: 12_000,
  decisionSeverity: 'NO_CONCERN' as const,
  ...over,
});
const analysis = (over: Partial<GameAnalysisResponse> = {}): GameAnalysisResponse => ({
  gameId: 'g1',
  whiteUsername: 'Rival',
  blackUsername: 'Hero',
  timeControl: 'blitz',
  analysisStatus: 'ANALYZED',
  movesAnalysed: 40,
  movesTotal: 40,
  plies: [ply(2, 'f6', 1.2), ply(4, 'g5', 3.1, { preMoveFen: `${FEN} `, decisionSeverity: 'CRITICAL' })],
  ...over,
});
const matches = (): SimilarPositionsResponse => ({
  queryFen: FEN,
  candidatesEvaluated: 1,
  shortlistedCandidatesCount: 1,
  engineCompletedCount: 1,
  dynamicSimilarityApplied: false,
  fallbackReason: null,
  queryStatus: 'COMPLETED',
  queryAchievedDepth: 16,
  queryPrincipalVariations: [],
  results: [
    {
      rank: 1,
      score: 18.75,
      staticScore: 18.75,
      dynamicScore: 0,
      positionId: 's1',
      fen: FEN,
      canonicalFen: FEN,
      searchStatus: 'COMPLETED',
      achievedDepth: 16,
      principalVariations: [],
      occurrences: [
        {
          id: 'o1',
          platformGameId: 'other',
          opponentUsername: 'Other',
          playerColor: 'BLACK',
          playedMove: 'e5',
          plyNumber: 12,
          gameResult: 'win',
          timeControl: 'blitz',
          playedAt: '2026-10-01T00:00:00Z',
          chessComUrl: null,
        },
      ],
    },
  ],
});

const show = (props: Partial<GameAnalysisViewProps> = {}) =>
  render(<GameAnalysisView sessionStatus="authenticated" accountStatus="connected" accountId="a1" accountUsername="Hero" {...props} />);
const open = async (props: Partial<GameAnalysisViewProps> = {}) => {
  const view = show({ snapshot: { gameId: 'g1', plyNumber: null, evalLossThreshold: 0.8, timingFilters: ['All'] }, ...props });
  await screen.findByText('Qualifying Mistake Moves');
  await screen.findAllByTestId('analysis-ply');
  return view;
};
const listedMoves = () => screen.getAllByTestId('analysis-ply').map((row) => row.textContent);

beforeEach(() => {
  window.history.replaceState(null, '', '#game-analysis');
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  similarPrefsStore.invalidate();
  vi.clearAllMocks();
  games.mockResolvedValue(page([game()]));
  read.mockResolvedValue(analysis());
  start.mockResolvedValue({ analysis: analysis(), retryAfterMs: null });
  similar.mockResolvedValue(matches());
});
afterEach(() => vi.useRealTimers());

describe('My Games list', () => {
  it('lists the account\'s games newest first as board cards with your result and what is known', async () => {
    games.mockResolvedValue(page([game({ openingName: 'King Pawn', moveCount: 2, analysisStatus: 'ANALYZED', mistakeCount: 2, blunderCount: 1 })]));
    show();
    const card = await screen.findByTestId('game-card');
    for (const words of ['Rival vs Hero', 'Loss', 'King Pawn', '2 moves', '2 mistakes · 1 blunder', 'View analysis']) {
      expect(card).toHaveTextContent(words);
    }
    expect(within(card).getByRole('link', { name: 'View game' })).toHaveAttribute('href', expect.stringContaining('chess.com'));
    expect(games).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'a1', page: 0, size: 50 }));
  });

  it('filters loaded games by speed and keeps a way out of an empty filter', async () => {
    const onNavigateImport = vi.fn();
    show({ onNavigateImport });
    await screen.findByTestId('game-card');
    fireEvent.click(screen.getByRole('button', { name: 'Rapid' }));
    expect(screen.getByText('No Rapid games found under active filter.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import Rapid Games' }));
    expect(onNavigateImport).toHaveBeenLastCalledWith(['RAPID']);
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByTestId('game-card')).toBeInTheDocument();
  });

  it('points to Import when there are no games', async () => {
    games.mockResolvedValue(page([]));
    const onNavigateImport = vi.fn();
    show({ onNavigateImport });
    expect(await screen.findByText(/No games found/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Import Games' }));
    expect(onNavigateImport).toHaveBeenLastCalledWith(['BULLET', 'BLITZ', 'RAPID', 'CLASSICAL']);
  });

  it('reads a stored analysis on "View analysis" without starting one', async () => {
    games.mockResolvedValue(page([game({ analysisStatus: 'ANALYZED' })]));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'View analysis' }));
    await screen.findByText('Qualifying Mistake Moves');
    await waitFor(() => expect(read).toHaveBeenCalledWith('g1', null));
    expect(start).not.toHaveBeenCalled();
  });

  it('queues a second game behind a running one and stays on the list', async () => {
    games.mockResolvedValue(page([game({ analysisStatus: 'IN_PROGRESS', movesAnalysed: 1, movesTotal: 2 }), game({ id: 'g2' })]));
    start.mockResolvedValue({ analysis: analysis({ gameId: 'g2', analysisStatus: 'WAITING', plies: [] }), retryAfterMs: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze' }));
    expect(await screen.findByText('Waiting…')).toBeInTheDocument();
    expect(start).toHaveBeenCalledWith('g2', undefined, null);
    expect(screen.queryByText('Qualifying Mistake Moves')).not.toBeInTheDocument();
  });

  it('keeps following a game queued behind the account analysis, where no listed game is running', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start.mockResolvedValue({ analysis: analysis({ analysisStatus: 'WAITING', plies: [] }), retryAfterMs: null });
    games.mockResolvedValueOnce(page([game()])).mockResolvedValue(page([game({ analysisStatus: 'ANALYZED', mistakeCount: 1, blunderCount: 0 })]));
    show({ accountAnalysisRunning: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze' }));
    expect(await screen.findByText('Waiting…')).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByText('1 mistake · 0 blunders')).toBeInTheDocument();
  });

  it('never reopens a game another account left open', async () => {
    show({
      sessionStatus: 'unauthenticated',
      accountStatus: 'unconnected',
      accountId: undefined,
      accountUsername: undefined,
      guestUsername: 'Second',
      snapshot: { owner: 'First', gameId: 'g1', plyNumber: 2, evalLossThreshold: 0.8, timingFilters: ['All'] },
    });
    expect(await screen.findByTestId('game-card')).toBeInTheDocument();
    expect(read).not.toHaveBeenCalled();
  });

  it('lists a guest\'s games by username with their analysis token', async () => {
    storeAnalysisToken('Hero', 'token');
    show({ sessionStatus: 'unauthenticated', accountStatus: 'unconnected', accountId: undefined, accountUsername: undefined, guestUsername: 'Hero' });
    await screen.findByTestId('game-card');
    expect(games).toHaveBeenCalledWith(expect.objectContaining({ username: 'Hero', token: 'token' }));
  });

  it('asks for nothing while the session loads, or with no account to ask about', () => {
    const { rerender } = show({ sessionStatus: 'loading' });
    rerender(<GameAnalysisView sessionStatus="authenticated" accountStatus="unconnected" />);
    expect(screen.getByText(/Connect your Chess.com account on the Import page/)).toBeInTheDocument();
    expect(games).not.toHaveBeenCalled();
  });

  it('closes the open game and shows only the new account\'s list when the account changes', async () => {
    const onSnapshot = vi.fn();
    const { rerender } = await open({ onSnapshot });
    games.mockResolvedValue(page([game({ id: 'other', blackUsername: 'Second' })]));
    rerender(<GameAnalysisView sessionStatus="authenticated" accountStatus="connected" accountId="a2" accountUsername="Second" onSnapshot={onSnapshot} />);
    expect(await screen.findByText('Rival vs Second')).toBeInTheDocument();
    expect(screen.queryByText('Qualifying Mistake Moves')).not.toBeInTheDocument();
    expect(onSnapshot).toHaveBeenLastCalledWith(null);
  });
});

describe('the analysis page', () => {
  it('filters by threshold and thinking time independently, and lists both sides with "Whole game"', async () => {
    read.mockResolvedValue(analysis({ plies: [ply(1, 'e4', 0, { playerColor: 'WHITE' }), ...analysis().plies] }));
    await open();
    expect(listedMoves()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Critical' }));
    expect(listedMoves()).toEqual([expect.stringContaining('g5')]);
    fireEvent.change(screen.getByLabelText('Eval Loss Threshold'), { target: { value: '1' } });
    expect(screen.getByRole('button', { name: 'Critical' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('switch', { name: 'Whole game' }));
    expect(listedMoves()).toHaveLength(3);
  });

  it('shows a requested move that is outside the filter, and keeps it', async () => {
    read.mockResolvedValue(analysis({ plies: [...analysis().plies, ply(6, 'a6', 0.1)] }));
    await open({ snapshot: { gameId: 'g1', plyNumber: 6, evalLossThreshold: 0.8, timingFilters: ['All'] } });
    expect(screen.getByTestId('move-detail')).toHaveTextContent('Ply 6: a6');
  });

  it('keeps the open move while more arrive, and counts them', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = analysis({ analysisStatus: 'IN_PROGRESS', movesAnalysed: 2, plies: [ply(2, 'f6', 1.2)] });
    read.mockResolvedValueOnce(running).mockResolvedValue(analysis({ analysisStatus: 'IN_PROGRESS' }));
    await open();
    await act(() => vi.advanceTimersByTimeAsync(2100));
    expect(await screen.findByText('1 new move')).toBeInTheDocument();
    expect(screen.getByTestId('move-detail')).toHaveTextContent('f6');
  });

  it('hands the open move to practice and to Similar Positions', async () => {
    const onPracticeMistake = vi.fn();
    const onFindSimilar = vi.fn();
    await open({ onPracticeMistake, onFindSimilar });
    fireEvent.click(screen.getByRole('button', { name: 'Practice this mistake' }));
    expect(onPracticeMistake).toHaveBeenCalledWith(expect.objectContaining({ plyNumber: 2 }), expect.objectContaining({ gameId: 'g1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Find similar positions' }));
    expect(onFindSimilar).toHaveBeenCalledWith(FEN, 'g1');
  });

  it('enables "Try again" only after the wait the busy engine asked for', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    start.mockResolvedValue({ analysis: analysis({ analysisStatus: 'PARTLY_ANALYZED' }), retryAfterMs: 5000 });
    games.mockResolvedValue(page([game()]));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze' }));
    expect(await screen.findByText(/The engine is busy/)).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(retry).toBeEnabled();
  });

  it('searches similar positions only once a section is opened, without the game itself, and words them plainly', async () => {
    const onPracticeSimilarPosition = vi.fn();
    await open({ onPracticeSimilarPosition });
    fireEvent.click(screen.getByRole('tab', { name: 'Similar' }));
    expect(similar).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Structural Similarities/ }));
    const card = await screen.findByTestId('board-card');
    expect(similar).toHaveBeenCalledTimes(1);
    expect(similar).toHaveBeenCalledWith(expect.objectContaining({ mode: 'STRUCTURAL', limit: 5, excludeGameId: 'g1', accountId: 'a1' }));
    await waitFor(() => expect(screen.queryByText(/Searching structural similar positions/)).not.toBeInTheDocument());
    expect(card).toHaveTextContent('Same position');
    expect(card).not.toHaveTextContent('18.75');
    fireEvent.click(within(card).getByRole('button', { name: 'Practice' }));
    expect(onPracticeSimilarPosition).toHaveBeenCalledWith(
      expect.objectContaining({ positionId: 's1' }),
      expect.objectContaining({ gameId: 'g1' }),
      expect.objectContaining({ plyNumber: 2 })
    );
  });

  it('reopens the sections left open, asking once', async () => {
    show({
      snapshot: { gameId: 'g1', plyNumber: 2, evalLossThreshold: 0.8, timingFilters: ['All'], sidebarTab: 'similar', expandedSections: { dynamic: true } },
    });
    expect(await screen.findByTestId('board-card')).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(similar).toHaveBeenCalledTimes(1);
  });

  it('after "Analyze", searches the moves at or above the chosen level and no other', async () => {
    similarPrefsStore.set({ level: 'BLUNDER', structural: 5, dynamic: 5 });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(similar).toHaveBeenCalledTimes(2));
    expect(similar.mock.calls.map(([params]) => params.fen)).toEqual([`${FEN} `, `${FEN} `]);
    expect(await screen.findByText('Structural 1 · Dynamic 1')).toBeInTheDocument();
  });

  it('counts a link to a never analysed game as "Analyze", at the chosen level', async () => {
    similarPrefsStore.set({ level: 'BLUNDER', structural: 5, dynamic: 5 });
    read.mockResolvedValue(analysis({ analysisStatus: 'NOT_ANALYZED', plies: [] }));
    window.history.replaceState(null, '', '#game-analysis?game=g1&ply=4');
    show();
    expect(await screen.findByTestId('move-detail')).toHaveTextContent('Ply 4: g5');
    expect(start).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(similar).toHaveBeenCalledTimes(2));
  });

  it('does not take its own address, after a reload, for a followed "Analyze" link', async () => {
    const first = await open();
    expect(window.history.state?.ownGame).toBe('g1');
    first.unmount();
    read.mockResolvedValue(analysis({ analysisStatus: 'NOT_ANALYZED', plies: [] }));
    show();
    expect(await screen.findByText('Not analysed yet')).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
  });

  it('leaves the arrow keys to the browser when a modifier is held', async () => {
    await open();
    fireEvent.keyDown(window, { key: 'ArrowRight', metaKey: true });
    fireEvent.keyDown(window, { key: 'ArrowRight', altKey: true });
    expect(screen.getByTestId('move-detail')).toHaveTextContent('Ply 2: f6');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByTestId('move-detail')).toHaveTextContent('Ply 4: g5');
  });

  it('forgets the open game\'s address when the account changes', async () => {
    const { rerender } = await open();
    expect(window.location.hash).toBe('#game-analysis?game=g1&ply=2');
    rerender(<GameAnalysisView sessionStatus="authenticated" accountStatus="connected" accountId="a2" accountUsername="Second" />);
    await waitFor(() => expect(window.location.hash).toBe('#game-analysis'));
  });

  it('reads a game a guest holds no token for as not analysed', async () => {
    read.mockRejectedValue(new AnalysisError(404));
    show({
      sessionStatus: 'unauthenticated',
      accountStatus: 'unconnected',
      accountId: undefined,
      accountUsername: undefined,
      guestUsername: 'Hero',
      snapshot: { gameId: 'g1', plyNumber: null, evalLossThreshold: 0.8, timingFilters: ['All'] },
    });
    expect(await screen.findByText('Not analysed yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Analyze' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('g1', 'Hero', null));
  });
});
