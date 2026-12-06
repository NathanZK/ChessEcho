import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { ImportGamesView } from '../components/ImportGamesView';
import { activeJobStore } from '../utils/browserStores';
import * as api from '../services/api';

const completedJob = { jobId: 'job-1', status: 'COMPLETED', username: 'hikaru', gamesImported: 5, gamesSkipped: 0, gamesFound: 5 };

describe('Import page similarity preparation', () => {
  afterEach(() => {
    act(() => activeJobStore.set(null));
    vi.restoreAllMocks();
  });

  it.each(['loading', 'error'] as const)(
    'sends no username request while the account id is unknown (%s session)',
    async (sessionStatus) => {
      const spy = vi.spyOn(api, 'fetchSimilarityPreparation').mockResolvedValue({ state: 'COMPLETED' } as never);
      act(() => activeJobStore.set(completedJob as never));
      render(<ImportGamesView sessionStatus={sessionStatus} accountStatus="loading" />);
      await act(async () => {});
      expect(spy).not.toHaveBeenCalledWith({ username: expect.anything() });
    }
  );

  it('names the account by id once it is known', async () => {
    const spy = vi.spyOn(api, 'fetchSimilarityPreparation').mockResolvedValue({ state: 'COMPLETED' } as never);
    act(() => activeJobStore.set({ ...completedJob, accountId: 'acc-1' } as never));
    render(
      <ImportGamesView
        sessionStatus="authenticated"
        accountStatus="connected"
        connectedAccountId="acc-1"
        connectedAccount={{ id: 'acc-1', username: 'hikaru' } as never}
      />
    );
    await act(async () => {});
    expect(spy).toHaveBeenNthCalledWith(1, { accountId: 'acc-1' });
  });
});
