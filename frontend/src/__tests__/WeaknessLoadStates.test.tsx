import React from 'react';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { WeaknessesList } from '../components/WeaknessesList';
import { AUTO_LOAD_DELAY_MS } from '../components/BoardCardGrid';
import * as api from '../services/api';
import { WeaknessResponse } from '../services/api';

/**
 * Issue #86 – weakness loading/pagination failure handling and stale-request
 * (request-generation ownership) behavior.
 */

vi.mock('react-chessboard', () => ({
  Chessboard: () => <div data-testid="mock-chessboard">Mock Chessboard</div>,
}));

// Controllable IntersectionObserver so tests can drive sentinel intersections.
type IOCallback = (entries: Array<{ isIntersecting: boolean }>) => void;
let observers: Array<{ cb: IOCallback }> = [];

class MockIntersectionObserver {
  cb: IOCallback;
  constructor(cb: IOCallback) {
    this.cb = cb;
    observers.push(this);
  }
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn(() => {
    observers = observers.filter((o) => o !== this);
  });
}

function fireSentinelIntersect() {
  act(() => {
    observers.forEach((o) => o.cb([{ isIntersecting: true }]));
  });
}

/** Auto-load waits before asking, so "nothing was requested" only means something after that wait. */
async function intersectAndWait() {
  fireSentinelIntersect();
  await act(() => new Promise((resolve) => setTimeout(resolve, AUTO_LOAD_DELAY_MS + 50)));
}

const LOADING = 'Loading positions…';
const FAILED = "We couldn't load your positions.";
const MORE_FAILED = "We couldn't load more positions.";
const CONNECT = 'Connect your Chess.com account on the Import page to see your positions.';
const LOAD_MORE = 'Load more positions';
const ALL = { phase: undefined, timeControl: undefined };
const rate = (percent: string, count: number, name = 'Mistake') => `${name} rate ${percent}% (${count} of 15)`;

Object.defineProperty(window, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: MockIntersectionObserver,
});
Object.defineProperty(global, 'IntersectionObserver', {
  writable: true,
  configurable: true,
  value: MockIntersectionObserver,
});

vi.mock('../services/api', async () => {
  const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
  return {
    ...actual,
    fetchWeaknesses: vi.fn(),
    fetchRecurringWeaknesses: vi.fn().mockResolvedValue([]),
  };
});

const baseItem: WeaknessResponse = {
  positionId: 'w-pos-base',
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  timesReached: 15,
  mistakeCount: 5,
  mistakeRate: 33.3,
  averageLoss: 1.25,
  priority: 4.2,
  bestMove: 'Nc6',
  acceptableMoves: [{ move: 'Nf6', evalLoss: 0.1 }],
  movesPlayed: [{ move: 'Bc5', timesPlayed: 4, averageLoss: 1.3 }],
  gameUrls: ['https://www.chess.com/game/live/10001'],
  evalCp: 35,
};

function makeItem(id: string, over: Partial<WeaknessResponse> = {}): WeaknessResponse {
  return { ...baseItem, positionId: id, ...over };
}

const PAGE_SIZE = 20;
const fullPage = (prefix: string) =>
  Array.from({ length: PAGE_SIZE }, (_, i) => makeItem(`${prefix}-${i}`));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('Weakness load & pagination failure states (Issue #86)', () => {
  beforeEach(() => {
    observers = [];
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not show accepted rows under a new threshold while its replacement loads', async () => {
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce([makeItem('accepted')])
      .mockReturnValueOnce(deferred<WeaknessResponse[]>().promise);
    const props = { username: 'hikaru', onSelectPractice: vi.fn() };
    const { rerender } = render(<WeaknessesList {...props} minEvalLoss={0.3} />);
    expect(await screen.findByText(rate('33.3', 5, 'Inaccuracy'))).toBeInTheDocument();

    rerender(<WeaknessesList {...props} minEvalLoss={1.5} />);

    expect(screen.queryByTestId('board-card')).not.toBeInTheDocument();
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(api.fetchWeaknesses).toHaveBeenLastCalledWith('hikaru', 'CHESS_COM', 'BOTH', 1.5, 3, 0, PAGE_SIZE, ALL);
  });

  it('does not expose accepted rows as matching a threshold whose request failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce([makeItem('accepted-at-0.3')])
      .mockRejectedValueOnce(new Error('Network error'));
    const props = { username: 'hikaru', onSelectPractice: vi.fn() };
    const { rerender } = render(<WeaknessesList {...props} minEvalLoss={0.3} />);

    await screen.findByTestId('board-card');
    rerender(<WeaknessesList {...props} minEvalLoss={1.5} />);

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.queryByTestId('board-card')).not.toBeInTheDocument();
    expect(api.fetchWeaknesses).toHaveBeenNthCalledWith(1, 'hikaru', 'CHESS_COM', 'BOTH', 0.3, 3, 0, PAGE_SIZE, ALL);
    expect(api.fetchWeaknesses).toHaveBeenNthCalledWith(2, 'hikaru', 'CHESS_COM', 'BOTH', 1.5, 3, 0, PAGE_SIZE, ALL);
  });

  it('pairs accepted rows with their request threshold when initial loads overlap', async () => {
    const oldRequest = deferred<WeaknessResponse[]>();
    const newRequest = deferred<WeaknessResponse[]>();
    vi.mocked(api.fetchWeaknesses)
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    const props = { username: 'hikaru', onSelectPractice: vi.fn() };
    const { rerender } = render(<WeaknessesList {...props} minEvalLoss={0.3} />);

    rerender(<WeaknessesList {...props} minEvalLoss={1.5} />);
    await act(async () => { newRequest.resolve([makeItem('current', { mistakeRate: 11.1, mistakeCount: 1 })]); });
    await act(async () => { oldRequest.resolve([makeItem('stale')]); });

    expect(screen.getAllByTestId('board-card')).toHaveLength(1);
    expect(screen.getByText(rate('11.1', 1, 'Blunder'))).toBeInTheDocument();
  });

  it('keeps pagination rows paired with their threshold and ignores a superseded page completion', async () => {
    const stalePage = deferred<WeaknessResponse[]>();
    const currentInitial = deferred<WeaknessResponse[]>();
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce(fullPage('initial'))
      .mockResolvedValueOnce(fullPage('page-one'))
      .mockReturnValueOnce(stalePage.promise)
      .mockReturnValueOnce(currentInitial.promise);
    const props = { username: 'hikaru', onSelectPractice: vi.fn() };
    const { rerender } = render(<WeaknessesList {...props} minEvalLoss={0.3} />);
    fireEvent.click(await screen.findByRole('button', { name: LOAD_MORE }));
    await waitFor(() => expect(screen.getAllByText(rate('33.3', 5, 'Inaccuracy'))).toHaveLength(40));

    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
    expect(api.fetchWeaknesses).toHaveBeenLastCalledWith('hikaru', 'CHESS_COM', 'BOTH', 0.3, 3, 2, PAGE_SIZE, ALL);
    rerender(<WeaknessesList {...props} minEvalLoss={1.5} />);
    await act(async () => { currentInitial.resolve(fullPage('current')); });
    await act(async () => { stalePage.resolve([makeItem('stale')]); });

    expect(screen.getAllByTestId('board-card')).toHaveLength(PAGE_SIZE);
    expect(screen.getAllByText(rate('33.3', 5, 'Blunder'))).toHaveLength(PAGE_SIZE);
  });

  it('loads guest-eligible weaknesses when a username is available without a session', async () => {
    vi.mocked(api.fetchWeaknesses).mockResolvedValue([]);

    render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

    await waitFor(() => {
      expect(api.fetchWeaknesses).toHaveBeenCalledWith(
        'hikaru',
        'CHESS_COM',
        'BOTH',
        expect.any(Number),
        expect.any(Number),
        0,
        PAGE_SIZE,
        ALL
      );
    });

    expect(await screen.findByText('No recurring weaknesses found with these filters.')).toBeInTheDocument();
    expect(screen.queryByText(CONNECT)).not.toBeInTheDocument();
  });

  // T12: the initial-load Retry must actually refetch (the current handler is a
  // no-op) and render cards on a subsequent success.
  it('T12: Retry after an initial-load error refetches and renders weakness cards', async () => {
    vi.mocked(api.fetchWeaknesses)
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce([makeItem('w-retry')]);

    render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

    const retry = await screen.findByRole('button', { name: /Retry/i });
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);

    await waitFor(() => {
      expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByText(rate('33.3', 5))).toBeInTheDocument();
    });
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  // T14: a stale initial-load rejection arriving AFTER a newer successful load
  // must not replace the rendered grid with the error card.
  it('T14: a stale reject cannot overwrite a newer successful load', async () => {
    const q: Deferred<WeaknessResponse[]>[] = [];
    vi.mocked(api.fetchWeaknesses).mockImplementation(() => {
      const d = deferred<WeaknessResponse[]>();
      q.push(d);
      return d.promise;
    });

    const { rerender } = render(
      <WeaknessesList username="hikaru" minEvalLoss={0.8} onSelectPractice={vi.fn()} />
    );

    await waitFor(() => expect(q.length).toBe(1)); // load A pending

    // Trigger a newer load B by changing a filter prop.
    rerender(
      <WeaknessesList username="hikaru" minEvalLoss={1.5} onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(q.length).toBe(2)); // load B pending

    // B (newer) resolves with distinctive data.
    await act(async () => {
      q[1].resolve([makeItem('w-newer', { mistakeRate: 11.1, mistakeCount: 1 })]);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(rate('11.1', 1, 'Blunder'))).toBeInTheDocument());

    // A (stale) rejects afterwards — must be ignored.
    await act(async () => {
      q[0].reject(new Error('stale HTTP 500'));
      await Promise.resolve();
    });

    expect(screen.getByText(rate('11.1', 1, 'Blunder'))).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  // T20 (stale RESOLVE): a superseded completion must not end the newer load's
  // loading state or let a sentinel intersection request another page.
  it('T20: a stale resolve does not drop the spinner or request another page while a newer load is in flight', async () => {
    const q: Deferred<WeaknessResponse[]>[] = [];
    vi.mocked(api.fetchWeaknesses).mockImplementation(() => {
      const d = deferred<WeaknessResponse[]>();
      q.push(d);
      return d.promise;
    });

    const { rerender } = render(
      <WeaknessesList username="hikaru" minEvalLoss={0.8} onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(q.length).toBe(1)); // A pending
    expect(screen.getByText(LOADING)).toBeInTheDocument();

    rerender(
      <WeaknessesList username="hikaru" minEvalLoss={1.5} onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(q.length).toBe(2)); // B pending, still loading

    // Stale A resolves with a FULL page (so a buggy path would set hasMore=true and
    // render A's grid). The current spinner must stay.
    await act(async () => {
      q[0].resolve(
        Array.from({ length: PAGE_SIZE }, (_, i) => makeItem(`stale-A-${i}`, { mistakeRate: 88.8, mistakeCount: 8 }))
      );
      await Promise.resolve();
    });

    // Loading flag ownership: spinner stays (B still in flight); A's data absent.
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(screen.queryByText(rate('88.8', 8))).not.toBeInTheDocument();

    // A sentinel intersection must not issue an extra page request while B loads. Only A and B were requested.
    await intersectAndWait();
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);

    // Newer B resolves — now the grid appears.
    await act(async () => {
      q[1].resolve([makeItem('w-current', { mistakeRate: 22.2, mistakeCount: 2 })]);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(rate('22.2', 2, 'Blunder'))).toBeInTheDocument());
  });

  // T20 (stale REJECT): the mirror case, which must also raise no error.
  it('T20: a stale reject does not drop the spinner, raise an error, or request another page while a newer load is in flight', async () => {
    const q: Deferred<WeaknessResponse[]>[] = [];
    vi.mocked(api.fetchWeaknesses).mockImplementation(() => {
      const d = deferred<WeaknessResponse[]>();
      q.push(d);
      return d.promise;
    });

    const { rerender } = render(
      <WeaknessesList username="hikaru" minEvalLoss={0.8} onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(q.length).toBe(1)); // A pending
    expect(screen.getByText(LOADING)).toBeInTheDocument();

    rerender(
      <WeaknessesList username="hikaru" minEvalLoss={1.5} onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(q.length).toBe(2)); // B pending, still loading

    // Stale A rejects — must be a total no-op for the superseded generation.
    await act(async () => {
      q[0].reject(new Error('stale HTTP 500'));
      await Promise.resolve();
    });

    // Spinner (owned by B) stays; the stale reject does not surface an error card.
    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();

    // No extra page request may leak through while B loads.
    await intersectAndWait();
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);

    // Newer B resolves — the grid appears, proving B still owned the generation.
    await act(async () => {
      q[1].resolve([makeItem('w-current', { mistakeRate: 22.2, mistakeCount: 2 })]);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText(rate('22.2', 2, 'Blunder'))).toBeInTheDocument());
  });

  // T16: a user-triggered pagination failure surfaces an inline error + Retry near
  // the sentinel, preserves retryability (no "no more data" collapse), and Retry
  // appends the next page.
  it('T16: pagination failure shows an inline error + Retry and does not collapse to "no more data"', async () => {
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce(fullPage('p0'))
      .mockRejectedValueOnce(new Error('page HTTP 500'))
      .mockResolvedValueOnce([makeItem('p1-only', { mistakeRate: 99.9, mistakeCount: 9 })]);

    render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

    const loadMore = await screen.findByRole('button', { name: LOAD_MORE });
    fireEvent.click(loadMore);

    // Inline pagination error region appears with a Retry control.
    const errorRegion = await screen.findByRole('alert');
    expect(errorRegion).toHaveTextContent(MORE_FAILED);
    const retry = within(errorRegion).getByRole('button', { name: /Retry/i });

    // Failure must not be silently mapped to a terminal "no more data" state:
    // the manual Load More affordance is replaced by the explicit Retry.
    expect(screen.queryByRole('button', { name: LOAD_MORE })).not.toBeInTheDocument();

    fireEvent.click(retry);

    await waitFor(() => {
      expect(screen.getByText(rate('99.9', 9))).toBeInTheDocument();
    });
    expect(screen.queryByText(MORE_FAILED)).not.toBeInTheDocument();
  });

  // T21: the pagination error is a stable, non-auto-retrying state until explicit
  // Retry; automatic sentinel intersections must not re-fire while it is shown.
  it('T21: a pagination error does not auto-retry and is only cleared by explicit Retry', async () => {
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce(fullPage('p0'))
      .mockRejectedValueOnce(new Error('page HTTP 500'))
      .mockResolvedValueOnce(fullPage('p1'));

    render(<WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />);

    const loadMore = await screen.findByRole('button', { name: LOAD_MORE });
    fireEvent.click(loadMore);

    await screen.findByText(MORE_FAILED);
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);

    // Automatic sentinel intersections must NOT trigger further page fetches.
    await intersectAndWait();
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);

    // The manual Load More button is suppressed while the error is shown.
    expect(screen.queryByRole('button', { name: LOAD_MORE })).not.toBeInTheDocument();

    // Explicit Retry clears the error and re-enables pagination.
    const errorRegion = screen.getByRole('alert');
    fireEvent.click(within(errorRegion).getByRole('button', { name: /Retry/i }));

    await waitFor(() => {
      expect(api.fetchWeaknesses).toHaveBeenCalledTimes(3);
    });
    await waitFor(() => {
      expect(screen.queryByText(MORE_FAILED)).not.toBeInTheDocument();
    });

    // With hasMore still true, a subsequent intersection can auto-load again. The button returns once the grid is
    // idle again; an intersection before that would be dropped.
    await screen.findByRole('button', { name: LOAD_MORE });
    fireSentinelIntersect();
    await waitFor(() => {
      expect(api.fetchWeaknesses).toHaveBeenCalledTimes(4);
    }, { timeout: 3000 });
  });

  // T22: disconnect invalidates any in-flight weakness generation so a late
  // initial resolve cannot repopulate the list or the parent header count.
  it('T22: a late initial resolve after disconnect does not repopulate list or header count', async () => {
    const onWeaknessCountChange = vi.fn();
    const first = deferred<WeaknessResponse[]>();
    vi.mocked(api.fetchWeaknesses).mockReturnValueOnce(first.promise);

    const { rerender } = render(
      <WeaknessesList
        username="hikaru"
        onSelectPractice={vi.fn()}
        onWeaknessCountChange={onWeaknessCountChange}
      />
    );
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(1));

    // Disconnect (account cleared) before the request settles.
    rerender(
      <WeaknessesList
        username={undefined}
        onSelectPractice={vi.fn()}
        onWeaknessCountChange={onWeaknessCountChange}
      />
    );
    await waitFor(() => expect(screen.getByText(CONNECT)).toBeInTheDocument());

    // The pre-disconnect request resolves with data — must be a total no-op.
    await act(async () => {
      first.resolve([makeItem('w-late', { mistakeRate: 44.4, mistakeCount: 4 })]);
      await Promise.resolve();
    });

    expect(screen.getByText(CONNECT)).toBeInTheDocument();
    expect(screen.queryByText(rate('44.4', 4))).not.toBeInTheDocument();
    // The header count must never be repopulated after disconnect.
    expect(onWeaknessCountChange).not.toHaveBeenCalledWith(1);
    expect(onWeaknessCountChange).toHaveBeenLastCalledWith(0);
  });

  it('T22: a late initial reject after disconnect does not raise the error card', async () => {
    const first = deferred<WeaknessResponse[]>();
    vi.mocked(api.fetchWeaknesses).mockReturnValueOnce(first.promise);

    const { rerender } = render(
      <WeaknessesList username="hikaru" onSelectPractice={vi.fn()} />
    );
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(1));

    rerender(<WeaknessesList username={undefined} onSelectPractice={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(CONNECT)).toBeInTheDocument());

    await act(async () => {
      first.reject(new Error('late HTTP 500'));
      await Promise.resolve();
    });

    // Disconnect is not a load failure: the error card must not appear.
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    expect(screen.getByText(CONNECT)).toBeInTheDocument();
  });

  // T22 (pagination): a late pagination completion after disconnect cannot append
  // rows, flip pagination, set a load-more error, or change the parent count.
  it('T22: a late pagination completion after disconnect is a total no-op', async () => {
    const onWeaknessCountChange = vi.fn();
    const page = deferred<WeaknessResponse[]>();
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce(fullPage('p0'))
      .mockReturnValueOnce(page.promise);

    const { rerender } = render(
      <WeaknessesList
        username="hikaru"
        onSelectPractice={vi.fn()}
        onWeaknessCountChange={onWeaknessCountChange}
      />
    );

    const loadMore = await screen.findByRole('button', { name: LOAD_MORE });
    fireEvent.click(loadMore); // page load in flight
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2));

    // Disconnect while page load is pending.
    rerender(
      <WeaknessesList
        username={undefined}
        onSelectPractice={vi.fn()}
        onWeaknessCountChange={onWeaknessCountChange}
      />
    );
    await waitFor(() => expect(screen.getByText(CONNECT)).toBeInTheDocument());

    // The stale page load resolves — must not repopulate the count.
    await act(async () => {
      page.resolve(fullPage('p1'));
      await Promise.resolve();
    });

    expect(screen.getByText(CONNECT)).toBeInTheDocument();
    expect(onWeaknessCountChange).toHaveBeenLastCalledWith(0);
    expect(screen.queryByText(MORE_FAILED)).not.toBeInTheDocument();
  });

  it('T22: a late pagination rejection after disconnect cannot affect the reconnected query', async () => {
    const onWeaknessCountChange = vi.fn();
    const stalePage = deferred<WeaknessResponse[]>();
    const replacement = deferred<WeaknessResponse[]>();
    const initialRows = fullPage('old').map((item) => ({
      ...item,
      mistakeRate: 66.6,
      mistakeCount: 6,
    }));
    const replacementRows = fullPage('new').map((item) => ({
      ...item,
      mistakeRate: 22.2,
      mistakeCount: 2,
    }));
    vi.mocked(api.fetchWeaknesses)
      .mockResolvedValueOnce(initialRows)
      .mockReturnValueOnce(stalePage.promise)
      .mockReturnValueOnce(replacement.promise)
      .mockResolvedValueOnce([]);

    const props = {
      onSelectPractice: vi.fn(),
      onWeaknessCountChange,
    };
    const { rerender } = render(<WeaknessesList username="hikaru" {...props} />);

    const loadMore = await screen.findByRole('button', { name: LOAD_MORE });
    await waitFor(() => expect(onWeaknessCountChange).toHaveBeenLastCalledWith(PAGE_SIZE));
    fireEvent.click(loadMore);
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.fetchWeaknesses).mock.calls[1][5]).toBe(1);

    rerender(<WeaknessesList username={undefined} {...props} />);
    await waitFor(() => {
      expect(screen.getByText(CONNECT)).toBeInTheDocument();
      expect(onWeaknessCountChange).toHaveBeenLastCalledWith(0);
    });

    rerender(<WeaknessesList username="magnus" {...props} />);
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(3));
    expect(screen.getByText(LOADING)).toBeInTheDocument();

    await act(async () => {
      stalePage.reject(new Error('stale page HTTP 500'));
      await Promise.resolve();
    });

    expect(screen.getByText(LOADING)).toBeInTheDocument();
    expect(screen.queryByText(rate('66.6', 6))).not.toBeInTheDocument();
    expect(onWeaknessCountChange).toHaveBeenLastCalledWith(0);
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    expect(screen.queryByText(MORE_FAILED)).not.toBeInTheDocument();
    await intersectAndWait();
    expect(api.fetchWeaknesses).toHaveBeenCalledTimes(3);

    await act(async () => {
      replacement.resolve(replacementRows);
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getAllByText(rate('22.2', 2))).toHaveLength(PAGE_SIZE));
    expect(screen.queryByText(rate('66.6', 6))).not.toBeInTheDocument();
    expect(onWeaknessCountChange).toHaveBeenLastCalledWith(PAGE_SIZE);

    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }));
    await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(4));
    expect(vi.mocked(api.fetchWeaknesses).mock.calls[3][5]).toBe(1);
  });

  it.each(['resolve', 'reject'] as const)(
    'cleanup ownership: an old weakness load cannot affect a remount when it later %ss',
    async (settlement) => {
      const onWeaknessCountChange = vi.fn();
      const oldLoad = deferred<WeaknessResponse[]>();
      const newLoad = deferred<WeaknessResponse[]>();
      const pageOne = deferred<WeaknessResponse[]>();
      vi.mocked(api.fetchWeaknesses)
        .mockReturnValueOnce(oldLoad.promise)
        .mockReturnValueOnce(newLoad.promise)
        .mockReturnValueOnce(pageOne.promise);

      const firstMount = render(
        <WeaknessesList
          username="hikaru"
          onSelectPractice={vi.fn()}
          onWeaknessCountChange={onWeaknessCountChange}
        />
      );
      await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(1));
      firstMount.unmount();

      render(
        <WeaknessesList
          username="magnus"
          onSelectPractice={vi.fn()}
          onWeaknessCountChange={onWeaknessCountChange}
        />
      );
      await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2));

      await act(async () => {
        if (settlement === 'resolve') {
          oldLoad.resolve([makeItem('old-row', { mistakeRate: 77.7, mistakeCount: 7 })]);
        } else {
          oldLoad.reject(new Error('stale unmounted HTTP 500'));
        }
        await Promise.resolve();
      });

      expect(screen.getByText(LOADING)).toBeInTheDocument();
      expect(screen.queryByText(rate('77.7', 7))).not.toBeInTheDocument();
      expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
      expect(api.fetchWeaknesses).toHaveBeenCalledTimes(2);

      await act(async () => {
        newLoad.resolve(fullPage('fresh'));
        await Promise.resolve();
      });
      await waitFor(() => expect(onWeaknessCountChange).toHaveBeenLastCalledWith(PAGE_SIZE));

      fireSentinelIntersect();
      await waitFor(() => expect(api.fetchWeaknesses).toHaveBeenCalledTimes(3), { timeout: 3000 });
      expect(vi.mocked(api.fetchWeaknesses).mock.calls[2][5]).toBe(1);
      await act(async () => {
        pageOne.resolve([]);
        await Promise.resolve();
      });
    }
  );
});
