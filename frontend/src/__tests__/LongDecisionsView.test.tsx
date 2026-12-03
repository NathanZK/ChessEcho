import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LongDecisionsView } from '../components/LongDecisionsView';
import * as api from '../services/api';
import type { LongDecisionOccurrence, LongDecisionPageResponse } from '../services/api';

vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { position: string } }) => (
    <div data-testid="long-decision-board">{options.position}</div>
  ),
}));

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchLongDecisions: vi.fn(),
  };
});

const accountId = '550e8400-e29b-41d4-a716-446655440010';

function occurrence(id: string, overrides: Partial<LongDecisionOccurrence> = {}): LongDecisionOccurrence {
  return {
    id,
    positionId: `position-${id}`,
    fen: '8/8/8/8/8/8/8/8 w - -',
    playerColor: 'WHITE',
    plyNumber: 1,
    movePlayed: 'Nf3',
    decisionTimeMs: 120_000,
    timeControl: 'RAPID',
    platformGameId: 'https://www.chess.com/game/live/172923974924',
    chessComUrl: 'https://www.chess.com/game/live/172923974924?move=1',
    playedAt: '2026-02-03T12:00:00Z',
    opponentUsername: 'opponent',
    severity: 'CRITICAL',
    ...overrides,
  };
}

function page(
  content: LongDecisionOccurrence[],
  overrides: Partial<LongDecisionPageResponse> = {},
): LongDecisionPageResponse {
  return {
    content,
    page: 0,
    size: 20,
    totalElements: content.length,
    totalPages: content.length > 0 ? 1 : 0,
    hasNext: false,
    ...overrides,
  };
}

const connectedProps = {
  accountId,
  sessionStatus: 'authenticated' as const,
  accountStatus: 'connected' as const,
  onRetryAccountLoad: vi.fn(),
  onNavigateImport: vi.fn(),
};

describe('LongDecisionsView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(page([occurrence('occurrence-1')]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const chooseSpeed = (user: ReturnType<typeof userEvent.setup>, name: string) =>
    user.click(screen.getByRole('button', { name }));

  it('defaults to all speeds at Significant and above and loads decisions for connected accounts', async () => {
    render(<LongDecisionsView {...connectedProps} />);

    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Severity')).toHaveValue('SIGNIFICANT');
    expect(screen.getByText('Decision time, not move quality.')).toBeInTheDocument();

    await waitFor(() =>
      expect(api.fetchLongDecisions).toHaveBeenCalledWith(
        accountId,
        { minSeverity: 'SIGNIFICANT', timeControl: undefined },
        0,
        20,
      ),
    );

    expect(await screen.findByTestId('long-decision-board')).toHaveTextContent('8/8/8/8/8/8/8/8 w - -');
    expect(screen.getByText('120.0 s')).toBeInTheDocument();
    expect(screen.getByText('Opponent: opponent')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View game' })).toHaveAttribute(
      'href',
      'https://www.chess.com/game/live/172923974924?move=1',
    );
  });

  it('offers the severity options and says what the bands mean for the chosen speed', async () => {
    const user = userEvent.setup();
    render(<LongDecisionsView {...connectedProps} />);

    const options = Array.from(screen.getByLabelText('Severity').querySelectorAll('option')).map((o) => o.value);
    expect(options).toEqual(['SIGNIFICANT', 'MINOR', 'CRITICAL']);
    expect(screen.getAllByText(/: Significant from \d+ s, Critical from \d+ s$/)).toHaveLength(4);

    await chooseSpeed(user, 'Rapid');
    expect(screen.getByText('Rapid: Significant from 60 s, Critical from 120 s')).toBeInTheDocument();
    expect(screen.getAllByText(/: Significant from/)).toHaveLength(1);
    await screen.findByTestId('long-decision-board');
  });

  it('triggers automatic search when speed or severity changes', async () => {
    const user = userEvent.setup();
    render(<LongDecisionsView {...connectedProps} />);

    await waitFor(() => expect(api.fetchLongDecisions).toHaveBeenCalledTimes(1));

    await chooseSpeed(user, 'Blitz');
    await waitFor(() =>
      expect(api.fetchLongDecisions).toHaveBeenLastCalledWith(
        accountId,
        { minSeverity: 'SIGNIFICANT', timeControl: 'BLITZ' },
        0,
        20,
      ),
    );

    await user.selectOptions(screen.getByLabelText('Severity'), 'CRITICAL');
    await waitFor(() =>
      expect(api.fetchLongDecisions).toHaveBeenLastCalledWith(
        accountId,
        { minSeverity: 'CRITICAL', timeControl: 'BLITZ' },
        0,
        20,
      ),
    );
  });

  it('displays the empty state and Clear filters restores the defaults', async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(page([]));
    render(<LongDecisionsView {...connectedProps} />);
    await chooseSpeed(user, 'Blitz');
    await user.selectOptions(screen.getByLabelText('Severity'), 'CRITICAL');

    expect(await screen.findByText('No long decisions found with these filters.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));

    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Severity')).toHaveValue('SIGNIFICANT');
    expect(await screen.findByText('No long decisions found with these filters.')).toBeInTheDocument();
  });

  it('renders loading, request error, and retry states', async () => {
    const user = userEvent.setup();
    let resolvePage!: (value: LongDecisionPageResponse) => void;
    vi.mocked(api.fetchLongDecisions).mockReturnValue(
      new Promise<LongDecisionPageResponse>((resolve) => {
        resolvePage = resolve;
      }),
    );
    render(<LongDecisionsView {...connectedProps} />);
    expect(await screen.findByRole('status')).toHaveTextContent('Loading your positions…');
    resolvePage(page([occurrence('loaded')]));
    expect(await screen.findByRole('link', { name: 'View game' })).toBeInTheDocument();

    vi.mocked(api.fetchLongDecisions)
      .mockRejectedValueOnce(new Error('service unavailable'))
      .mockResolvedValueOnce(page([occurrence('retried')]));

    await chooseSpeed(user, 'Blitz');
    expect(await screen.findByText("We couldn't load your positions.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('link', { name: 'View game' })).toHaveAttribute(
      'href',
      'https://www.chess.com/game/live/172923974924?move=1',
    );
  });

  it('loads more individual occurrences and ignores stale query responses', async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: LongDecisionPageResponse) => void;
    vi.mocked(api.fetchLongDecisions)
      .mockImplementationOnce(
        () =>
          new Promise<LongDecisionPageResponse>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(
        page([occurrence('current', { chessComUrl: 'https://www.chess.com/game/live/111?move=1' })], {
          hasNext: true,
          totalElements: 2,
          totalPages: 2,
        }),
      )
      .mockResolvedValueOnce(
        page([occurrence('next', { chessComUrl: 'https://www.chess.com/game/live/222?move=2' })], {
          page: 1,
          totalElements: 2,
        }),
      );

    render(<LongDecisionsView {...connectedProps} />);

    // Trigger second query by changing speed
    await chooseSpeed(user, 'Blitz');
    expect(await screen.findByRole('link', { name: 'View game' })).toHaveAttribute(
      'href',
      'https://www.chess.com/game/live/111?move=1',
    );

    // Resolve first query (stale)
    await act(async () => resolveFirst(page([occurrence('stale')])));

    await user.click(screen.getByRole('button', { name: 'Load more positions' }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'View game' })).toHaveLength(2));
    expect(screen.getAllByRole('link', { name: 'View game' })[1]).toHaveAttribute(
      'href',
      'https://www.chess.com/game/live/222?move=2',
    );
    expect(screen.getAllByTestId('long-decision-board')).toHaveLength(2);
  });

  it('reloads the page to retry a failed session check', () => {
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(
      <LongDecisionsView
        {...connectedProps}
        accountId={undefined}
        sessionStatus="error"
        accountStatus="unconnected"
      />,
    );

    expect(screen.getByText("We couldn't load your positions.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledOnce();
    expect(api.fetchLongDecisions).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('offers account loading, retry, and no-account states without querying', () => {
    const onRetry = vi.fn();
    const onNavigateImport = vi.fn();
    const { rerender } = render(
      <LongDecisionsView
        {...connectedProps}
        accountId={undefined}
        sessionStatus="loading"
        accountStatus="loading"
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Loading your positions…');
    expect(api.fetchLongDecisions).not.toHaveBeenCalled();

    rerender(
      <LongDecisionsView
        {...connectedProps}
        accountId={undefined}
        accountStatus="error"
        onRetryAccountLoad={onRetry}
        onNavigateImport={onNavigateImport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(api.fetchLongDecisions).not.toHaveBeenCalled();

    rerender(
      <LongDecisionsView
        {...connectedProps}
        accountId={undefined}
        accountStatus="unconnected"
        onNavigateImport={onNavigateImport}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Go to Import' }));
    expect(onNavigateImport).toHaveBeenCalledOnce();
    expect(api.fetchLongDecisions).not.toHaveBeenCalled();
  });

  it('does not dispatch search requests for unauthenticated sessions', () => {
    render(
      <LongDecisionsView
        {...connectedProps}
        accountId={undefined}
        sessionStatus="unauthenticated"
        accountStatus="unconnected"
      />,
    );
    expect(screen.getByText('Sign in to see your positions.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(api.fetchLongDecisions).not.toHaveBeenCalled();
  });

  it('adopts valid backend chessComUrl with target="_blank" and rel="noopener noreferrer"', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('valid-backend', {
          chessComUrl: 'https://www.chess.com/game/live/999?move=7',
          platformGameId: '12345',
        }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);
    const link = await screen.findByRole('link', { name: 'View game' });
    expect(link).toHaveAttribute('href', 'https://www.chess.com/game/live/999?move=7');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('falls back to buildExactPlyChessComUrl when chessComUrl is null or undefined', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('null-backend', {
          chessComUrl: null,
          platformGameId: 'https://www.chess.com/game/live/123456789',
          plyNumber: 4,
          timeControl: 'BLITZ',
        }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);
    const link = await screen.findByRole('link', { name: 'View game' });
    expect(link).toHaveAttribute('href', 'https://www.chess.com/game/live/123456789?move=4');
  });

  it('falls back to buildExactPlyChessComUrl when chessComUrl is empty or whitespace', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('empty-backend', {
          chessComUrl: '   ',
          platformGameId: 'https://www.chess.com/game/daily/987654',
          plyNumber: 15,
          timeControl: 'RAPID',
        }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);
    const link = await screen.findByRole('link', { name: 'View game' });
    expect(link).toHaveAttribute('href', 'https://www.chess.com/game/daily/987654?move=15');
  });

  it('falls back to buildExactPlyChessComUrl when chessComUrl is malformed', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('malformed-backend', {
          chessComUrl: 'https://untrusted-phishing.com/game/live/123',
          platformGameId: 'https://www.chess.com/game/live/123',
          plyNumber: 2,
        }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);
    const link = await screen.findByRole('link', { name: 'View game' });
    expect(link).toHaveAttribute('href', 'https://www.chess.com/game/live/123?move=2');
  });

  it('omits View game link when both chessComUrl and fallback resolution are unresolvable', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('unresolvable', {
          chessComUrl: null,
          platformGameId: 'not-a-valid-id-or-url',
        }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);
    expect(await screen.findByText('120.0 s')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'View game' })).not.toBeInTheDocument();
  });

  it('shows the server order with each decision\'s band name', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page(
        (['MINOR', 'CRITICAL', 'SIGNIFICANT', 'NO_CONCERN', 'UNKNOWN'] as const).map((severity) =>
          occurrence(severity, { severity }),
        ),
      ),
    );
    render(<LongDecisionsView {...connectedProps} />);

    const cards = await screen.findAllByTestId('board-card');
    ['Minor', 'Critical', 'Significant', 'No concern', 'Unclassified'].forEach((label, index) => {
      expect(within(cards[index]).getByText(label)).toBeInTheDocument();
    });
  });

  it('formats clock time to one decimal and says when a date is missing or invalid', async () => {
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(
      page([
        occurrence('one-sec', { decisionTimeMs: 1_000, playedAt: null }),
        occurrence('bad-date', { decisionTimeMs: 1_500, playedAt: 'not-a-date' }),
      ]),
    );
    render(<LongDecisionsView {...connectedProps} />);

    expect(await screen.findByText('1.0 s')).toBeInTheDocument();
    expect(screen.getByText('1.5 s')).toBeInTheDocument();
    expect(screen.getAllByText('Date unknown')).toHaveLength(2);
  });

  it('renders loadMore failure error and successfully retries loading more', async () => {
    const user = userEvent.setup();
    vi.mocked(api.fetchLongDecisions)
      .mockResolvedValueOnce(
        page([occurrence('first')], { hasNext: true, totalElements: 2, totalPages: 2 }),
      )
      .mockRejectedValueOnce(new Error('pagination error'))
      .mockResolvedValueOnce(
        page([occurrence('second')], { page: 1, hasNext: false, totalElements: 2, totalPages: 2 }),
      );

    render(<LongDecisionsView {...connectedProps} />);

    await user.click(await screen.findByRole('button', { name: 'Load more positions' }));

    expect(await screen.findByText("We couldn't load more positions.")).toBeInTheDocument();
    expect(screen.getAllByTestId('board-card')).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'View game' })).toHaveLength(2));
    expect(screen.queryByText("We couldn't load more positions.")).not.toBeInTheDocument();
  });

  it('invokes onExplorePosition with the complete occurrence context when Practice this decision is clicked', async () => {
    const user = userEvent.setup();
    const testOccurrence = occurrence('explore-occ-1', {
      fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      movePlayed: 'e5',
      decisionTimeMs: 45_000,
      timeControl: 'RAPID',
      severity: 'SIGNIFICANT',
    });
    vi.mocked(api.fetchLongDecisions).mockResolvedValue(page([testOccurrence]));

    const onExplorePosition = vi.fn().mockReturnValue(true);
    render(<LongDecisionsView {...connectedProps} onExplorePosition={onExplorePosition} />);

    const exploreButton = await screen.findByRole('button', { name: 'Practice this decision' });
    await user.click(exploreButton);

    expect(onExplorePosition).toHaveBeenCalledTimes(1);
    expect(onExplorePosition).toHaveBeenCalledWith(testOccurrence);
  });
});
