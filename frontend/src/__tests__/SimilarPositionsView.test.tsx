import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import {
  SimilarPositionsView,
  type SimilarPositionsReturnSnapshot,
  type SimilarPositionsViewProps,
} from '../components/SimilarPositionsView';
import { similarCountStore } from '../utils/browserStores';
import * as api from '../services/api';
import type { SimilarPositionsResponse } from '../services/api';

vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { position: string } }) => (
    <div data-testid="mock-chessboard">{options.position}</div>
  ),
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchSimilarPositions: vi.fn(),
    fetchPositionOccurrences: vi.fn(),
    fetchSimilarityPreparation: vi.fn(),
  };
});

const mockConnectedAccount: api.AccountSummary = {
  id: '550e8400-e29b-41d4-a716-446655440010',
  platform: 'CHESS_COM',
  username: 'testgrandmaster',
};

const validFen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';

const mockResponse: SimilarPositionsResponse = {
  queryFen: validFen,
  candidatesEvaluated: 120,
  shortlistedCandidatesCount: 100,
  engineCompletedCount: 98,
  dynamicSimilarityApplied: true,
  fallbackReason: null,
  queryStatus: 'COMPLETED',
  queryAchievedDepth: 8,
  queryPrincipalVariations: [{ rank: 1, moves: ['Nf3'], achievedDepth: 8 }],
  results: [
    {
      rank: 1,
      score: 18.75,
      staticScore: 15.0,
      dynamicScore: 18.75,
      positionId: 'pos-1',
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3',
      canonicalFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq -',
      searchStatus: 'COMPLETED',
      achievedDepth: 8,
      principalVariations: [{ rank: 1, moves: ['Nc3'], achievedDepth: 8 }],
      occurrences: [
        {
          id: 'occ-1',
          platformGameId: 'https://www.chess.com/game/live/123456789',
          playedMove: 'Nc3',
          plyNumber: 5,
          playerColor: 'WHITE',
          playedAt: '2026-02-15T10:00:00Z',
          opponentUsername: 'rival_player',
          timeControl: '600',
          gameResult: 'win',
          chessComUrl: 'https://www.chess.com/game/live/123456789?move=5',
        },
      ],
    },
    {
      rank: 2,
      score: 15.2,
      staticScore: 12.0,
      dynamicScore: 15.2,
      positionId: 'pos-2',
      fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 4 4',
      canonicalFen: 'r1bqkb1r/pppp1ppp/2n2n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -',
      searchStatus: 'COMPLETED',
      achievedDepth: 8,
      principalVariations: [{ rank: 1, moves: ['d3'], achievedDepth: 8 }],
      occurrences: [
        {
          id: 'occ-2',
          platformGameId: 'unverified-id-999',
          playedMove: 'd3',
          plyNumber: 7,
          playerColor: 'WHITE',
          playedAt: null,
          opponentUsername: null,
          timeControl: null,
          gameResult: null,
          chessComUrl: null,
        },
      ],
    },
  ],
};

const box = () => screen.getByLabelText<HTMLInputElement>('FEN Position');
const typeFen = (value: string) => fireEvent.change(box(), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const renderView = (props: Partial<SimilarPositionsViewProps> = {}) =>
  render(<SimilarPositionsView connectedAccount={mockConnectedAccount} onExplorePosition={vi.fn()} {...props} />);
const searchFor = (fen: string = validFen) => {
  typeFen(fen);
  press('Search');
};
const lastRequest = () => vi.mocked(api.fetchSimilarPositions).mock.lastCall?.[0];
const respond = (over: Partial<SimilarPositionsResponse> = {}) =>
  vi.mocked(api.fetchSimilarPositions).mockResolvedValue({ ...mockResponse, ...over });

describe('SimilarPositionsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    similarCountStore.invalidate();
    window.location.hash = 'similar-positions';
    respond();
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'READY', preparedPositions: 0, totalPositions: 0 });
  });

  it('has the plain title and words, a 10 or 20 menu starting at 10, and a slider without numbers', () => {
    const { container } = renderView();

    expect(screen.getByRole('heading', { name: 'Find similar positions' })).toBeInTheDocument();
    const menu = screen.getByLabelText<HTMLSelectElement>('Results limit');
    expect([...menu.options].map((option) => option.value)).toEqual(['10', '20']);
    expect(menu.value).toBe('10');
    expect(screen.getByLabelText('Match more on')).toHaveValue('0.6');
    expect(container).toHaveTextContent('Piece placement');
    expect(container).not.toHaveTextContent(/\(0\.0\)|Target account|Retrieval Error|static pawn structures/);
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Structural' })).toHaveAttribute('aria-pressed', 'true');
    container.querySelectorAll('.material-symbols-outlined').forEach((icon) => expect(icon).toHaveAttribute('aria-hidden', 'true'));
  });

  it('searches with the chosen settings, again on each change, and writes the position into the link', async () => {
    renderView();
    searchFor();
    await screen.findAllByTestId('board-card');
    expect(lastRequest()).toMatchObject({ fen: validFen, accountId: mockConnectedAccount.id, limit: 10, mode: 'STRUCTURAL', alpha: 0.6, includeQueryPosition: true });
    expect(new URLSearchParams(window.location.hash.split('?')[1]).get('fen')).toBe(validFen);

    // A drag sends one search once it settles, not one per step.
    fireEvent.change(screen.getByLabelText('Match more on'), { target: { value: '0.7' } });
    fireEvent.change(screen.getByLabelText('Match more on'), { target: { value: '0.75' } });
    await waitFor(() => expect(lastRequest()).toMatchObject({ alpha: 0.75 }));
    expect(api.fetchSimilarPositions).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Results limit'), { target: { value: '20' } });
    expect(lastRequest()).toMatchObject({ limit: 20 });
    press('Dynamic');
    expect(lastRequest()).toMatchObject({ mode: 'DYNAMIC', alpha: undefined });
    expect(screen.queryByLabelText('Match more on')).not.toBeInTheDocument();
    expect(localStorage.getItem('chessecho_similar_count')).toBe('20');
  });

  it('shows each result as a board card with Practice and View game', async () => {
    const onExplorePosition = vi.fn();
    renderView({ onExplorePosition });
    searchFor();

    expect(await screen.findAllByTestId('board-card')).toHaveLength(2);
    const links = screen.getAllByRole('link', { name: 'View game' });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://www.chess.com/game/live/123456789?move=5');

    fireEvent.click(screen.getAllByRole('button', { name: 'Practice' })[0]);
    const fen = mockResponse.results[0].fen;
    expect(onExplorePosition).toHaveBeenCalledWith({ fen, sanHistory: [], historyStartFen: fen, positionId: 'pos-1' });
  });

  it('puts the searched position first and lists every time from the occurrences read', async () => {
    const [first, second] = mockResponse.results;
    const same = { ...second, canonicalFen: validFen, timesReached: 3 };
    respond({ results: [first, same] });
    vi.mocked(api.fetchPositionOccurrences).mockResolvedValue([
      { gameId: 'g1', platformGameId: '1', plyNumber: 5, playedAt: '2026-04-03T12:00:00Z', movePlayed: 'Bc5', severity: 'BLUNDER' },
    ]);
    renderView();
    searchFor();

    const cards = await screen.findAllByTestId('board-card');
    expect(cards[0]).toHaveTextContent('Same position, 3 times');
    press('Show all 3 times');

    expect(await screen.findByRole('listitem')).toHaveAttribute('data-band', 'BLUNDER');
    expect(api.fetchPositionOccurrences).toHaveBeenCalledWith(same.positionId, mockConnectedAccount.id, 'WHITE');
  });

  it('says when Dynamic could not analyse the position and switches to structure only when asked', async () => {
    respond({ results: [], fallbackReason: 'CAPACITY_EXCEEDED' });
    renderView();
    press('Dynamic');
    searchFor();

    expect(await screen.findByText("We couldn't analyse this position right now.")).toBeInTheDocument();
    expect(screen.queryByText(/No similar positions found/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dynamic' })).toHaveAttribute('aria-pressed', 'true');

    press('Try again');
    expect(lastRequest()).toMatchObject({ mode: 'DYNAMIC', fen: validFen });
    press('Search by structure instead');
    expect(lastRequest()).toMatchObject({ mode: 'STRUCTURAL', fen: validFen });
  });

  it('shows unchecked matches with a notice', async () => {
    respond({ fallbackReason: 'ENGINE_UNRESPONSIVE' });
    renderView();
    searchFor();

    expect(await screen.findByText("These are ordered without the engine's check right now.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getAllByTestId('board-card')).toHaveLength(2);
  });

  it('says the games are still being prepared instead of finding nothing, for Dynamic only', async () => {
    respond({ results: [] });
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'RUNNING', preparedPositions: 120, totalPositions: 300 });
    renderView();
    searchFor();
    expect(await screen.findByText('No similar positions found for this position.')).toBeInTheDocument();
    expect(api.fetchSimilarityPreparation).not.toHaveBeenCalled();

    press('Dynamic');

    expect(await screen.findByText('Dynamic search is still getting your games ready: 120 of 300 positions.')).toBeInTheDocument();
    expect(screen.queryByText(/No similar positions found/)).not.toBeInTheDocument();
  });

  it('does not call a search of half-prepared games "nothing found", and searches again once they are ready', async () => {
    vi.mocked(api.fetchSimilarPositions)
      .mockResolvedValueOnce({ ...mockResponse, results: [], preparationState: 'RUNNING', preparedPositions: 1, totalPositions: 3 })
      .mockResolvedValueOnce({ ...mockResponse, preparationState: 'READY' });
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'READY', preparedPositions: 3, totalPositions: 3 });
    renderView();
    press('Dynamic');
    searchFor();

    expect(await screen.findAllByTestId('board-card')).toHaveLength(2);
    expect(api.fetchSimilarPositions).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/No similar positions found/)).not.toBeInTheDocument();
  });

  it('searches again on return when it was left while still searching', async () => {
    renderView({
      initialSnapshot: { fenInput: validFen, searched: { fen: validFen }, response: null, unfinished: true, activeAccountId: mockConnectedAccount.id, mode: 'DYNAMIC', alpha: 0.6 },
    });

    expect(await screen.findAllByTestId('board-card')).toHaveLength(2);
    expect(lastRequest()).toMatchObject({ fen: validFen, mode: 'DYNAMIC' });
  });

  it.each([
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', "The starting position is in every game, so it isn't searched."],
    ['rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR', 'Add which side moves.'],
  ])('shows a linked position that cannot be searched with its reason: %j', async (fen, message) => {
    renderView({ linked: { fen } });

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(box().value).toBe(fen);
    expect(api.fetchSimilarPositions).not.toHaveBeenCalled();
  });

  it('offers Retry after a failed search', async () => {
    vi.mocked(api.fetchSimilarPositions).mockRejectedValueOnce(new Error('500'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderView();
    searchFor();
    expect(await screen.findByText("We couldn't search your games. Try again.")).toBeInTheDocument();

    press('Retry');

    expect(await screen.findAllByTestId('board-card')).toHaveLength(2);
  });

  it('keeps the previous results while searching and drops an older, slower answer', async () => {
    renderView();
    searchFor();
    await screen.findAllByTestId('board-card');
    let answerSlow: (value: SimilarPositionsResponse) => void = () => {};
    vi.mocked(api.fetchSimilarPositions)
      .mockReturnValueOnce(new Promise((resolve) => { answerSlow = resolve; }))
      .mockResolvedValueOnce({ ...mockResponse, results: [mockResponse.results[0]] });

    press('Dynamic');
    expect(screen.getByText('Searching…')).toBeInTheDocument();
    expect(screen.getAllByTestId('board-card')).toHaveLength(2);
    press('Structural');
    await waitFor(() => expect(screen.getAllByTestId('board-card')).toHaveLength(1));
    await act(async () => answerSlow({ ...mockResponse, results: [] }));

    expect(screen.getAllByTestId('board-card')).toHaveLength(1);
  });

  it.each([
    ['succeeds', false],
    ['fails', true],
  ])('dims the results behind a spinner while a slider search runs, until it %s', async (_, fails) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderView();
    searchFor();
    await screen.findAllByTestId('board-card');
    expect(screen.queryByTestId('search-spinner')).not.toBeInTheDocument();
    let succeed: (value: SimilarPositionsResponse) => void = () => {};
    let fail: (reason: Error) => void = () => {};
    vi.mocked(api.fetchSimilarPositions).mockReturnValueOnce(new Promise((resolve, reject) => { succeed = resolve; fail = reject; }));

    fireEvent.change(screen.getByLabelText('Match more on'), { target: { value: '0.8' } });

    expect(await screen.findByTestId('search-spinner')).toBeInTheDocument();
    const results = screen.getAllByTestId('board-card')[0].closest('[aria-busy]');
    expect(results).toHaveAttribute('aria-busy', 'true');
    expect(results).toHaveClass('opacity-50');

    await act(async () => (fails ? fail(new Error('offline')) : succeed(mockResponse)));

    expect(screen.queryByTestId('search-spinner')).not.toBeInTheDocument();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it.each([
    ['not a position', "That isn't a valid position."],
    ['rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR', 'Add which side moves.'],
    ['rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', "The starting position is in every game, so it isn't searched."],
  ])('does not search %j and says why', (fen, message) => {
    renderView();
    searchFor(fen);

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(api.fetchSimilarPositions).not.toHaveBeenCalled();
  });

  it('searches as soon as a missing side is chosen, and when a sample chip is pressed', () => {
    renderView();
    searchFor('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R');
    press('White to move');
    expect(lastRequest()?.fen).toBe('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w - - 0 1');

    press('Italian Game');
    expect(lastRequest()?.fen).toContain('r1bqk1nr/pppp1ppp');
  });

  it('sends a visitor with no account to Import and never searches', () => {
    const onNavigateImport = vi.fn();
    render(<SimilarPositionsView onExplorePosition={vi.fn()} onNavigateImport={onNavigateImport} />);
    press('Italian Game');
    press('Go to Import');

    expect(screen.getByText('Connect your Chess.com account on the Import page to search your games.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(onNavigateImport).toHaveBeenCalled();
    expect(api.fetchSimilarPositions).not.toHaveBeenCalled();
  });

  it('searches a linked position leaving its game out, until a different position is searched', async () => {
    renderView({ linked: { fen: validFen, excludeGameId: 'game-7' } });
    await waitFor(() => expect(lastRequest()).toMatchObject({ fen: validFen, excludeGameId: 'game-7' }));

    press('Dynamic');
    expect(lastRequest()).toMatchObject({ excludeGameId: 'game-7' });
    press('Italian Game');
    expect(lastRequest()?.excludeGameId).toBeUndefined();
    expect(window.location.hash).not.toContain('excludeGameId');
  });

  it('clears the results, the typed position and the link when the account changes', async () => {
    const view = renderView();
    searchFor();
    await screen.findAllByTestId('board-card');

    view.rerender(
      <SimilarPositionsView connectedAccount={{ ...mockConnectedAccount, id: 'other-account' }} onExplorePosition={vi.fn()} />
    );

    expect(screen.queryByTestId('board-card')).not.toBeInTheDocument();
    expect(box().value).toBe('');
    expect(window.location.hash).toBe('#similar-positions');
    expect(api.fetchSimilarPositions).toHaveBeenCalledTimes(1);
  });

  it('comes back with the position, settings and results it was left with, without searching again', () => {
    const snapshot: SimilarPositionsReturnSnapshot = {
      fenInput: validFen,
      searched: { fen: validFen },
      response: mockResponse,
      activeAccountId: mockConnectedAccount.id,
      mode: 'DYNAMIC',
      alpha: 0.6,
    };
    renderView({ initialSnapshot: snapshot });

    expect(box().value).toBe(validFen);
    expect(screen.getByRole('button', { name: 'Dynamic' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByTestId('board-card')).toHaveLength(2);
    expect(api.fetchSimilarPositions).not.toHaveBeenCalled();
  });
});
