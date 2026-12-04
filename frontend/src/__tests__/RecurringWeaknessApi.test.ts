import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  triggerRecurringDiscovery,
  getRecurringDiscoveryJobStatus,
  cancelRecurringDiscoveryJob,
  fetchRecurringWeaknesses,
  DiscoveryApiError,
  type RecurringDiscoveryRequest,
  type RecurringDiscoveryJobResponse,
  type RecurringWeaknessResponse,
} from '../services/api';

describe('Recurring Weakness API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const mockJob: RecurringDiscoveryJobResponse = {
    jobId: '11111111-2222-3333-4444-555555555555',
    accountId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    status: 'PROCESSING',
    progressPercent: 45,
    stage: 'CLUSTERING',
    errorMessage: null,
    createdAt: '2026-11-09T00:00:00Z',
    updatedAt: '2026-11-09T00:01:00Z',
  };

  const mockWeakness: RecurringWeaknessResponse = {
    clusterId: 'c1111111-2222-3333-4444-555555555555',
    clusterType: 'STRUCTURAL',
    representativeFen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
    memberPositionCount: 5,
    totalOccurrences: 20,
    distinctGamesCount: 15,
    mistakeCount: 12,
    rates: { inaccuracy: 10, mistake: 20, blunder: 25 },
    meanMistakeLoss: 1.1,
    criticality: 'MISTAKE',
    playablePositionCount: 1,
    results: { wins: 2, draws: 1, losses: 1, scoreRate: 62.5 },
    evaluatedOccurrences: 20,
    unevaluatedOccurrences: 0,
    evalLossDistribution: { '0.8-1.5': 8, '1.5-3.0': 4 },
    evalLossPercentages: { '0.8-1.5': 66.7, '1.5-3.0': 33.3 },
    timeControlDecisionStats: [],
    formatBreakdown: { 'RAPID': 12, 'BLITZ': 8 },
  };

  it('triggers recurring discovery with request payload and double-submit CSRF headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 202,
        json: async () => mockJob,
      })
    );

    const request: RecurringDiscoveryRequest = {
      accountId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      rebuild: true,
    };

    const result = await triggerRecurringDiscovery(request);
    expect(result).toEqual(mockJob);

    const [url, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/weaknesses/recurring/discover');
    expect(options.method).toBe('POST');
    expect(options.headers).toMatchObject({
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(options.body as string)).toEqual(request);
  });

  it('polls job status by ID', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => mockJob,
      })
    );

    const result = await getRecurringDiscoveryJobStatus('11111111-2222-3333-4444-555555555555');
    expect(result).toEqual(mockJob);

    const [url, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/weaknesses/recurring/jobs/11111111-2222-3333-4444-555555555555');
    expect(options.method).toBe('GET');
    expect(options.headers).toEqual({});
  });

  it('sends the guest access token when polling a guest discovery job', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => mockJob })
    );

    await getRecurringDiscoveryJobStatus('11111111-2222-3333-4444-555555555555', 'guest-token');

    const [, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(options.headers).toEqual({ 'X-Discovery-Job-Token': 'guest-token' });
  });

  it('cancels a discovery job with the guest access token and no account selectors', async () => {
    const cancelledJob = { ...mockJob, status: 'CANCELLED' as const };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => cancelledJob,
      })
    );

    const result = await cancelRecurringDiscoveryJob('11111111-2222-3333-4444-555555555555', 'guest-token');
    expect(result).toEqual(cancelledJob);

    const [url, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/weaknesses\/recurring\/jobs\/11111111-2222-3333-4444-555555555555\/cancel$/);
    expect(options.method).toBe('POST');
    expect((options.headers as Record<string, string>)['X-Discovery-Job-Token']).toBe('guest-token');
  });

  it('turns discovery HTTP errors into readable DiscoveryApiErrors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'DISCOVERY_JOB_CONFLICT' }) })
    );

    const error = await cancelRecurringDiscoveryJob('job-1', 'token').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DiscoveryApiError);
    expect(error).toMatchObject({ status: 409, code: 'DISCOVERY_JOB_CONFLICT', message: 'This discovery job has already finished.' });
  });

  it('fetches recurring weaknesses with accountId selector', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [mockWeakness],
      })
    );

    const result = await fetchRecurringWeaknesses('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(result).toEqual([mockWeakness]);

    const [url, options] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/weaknesses/recurring?accountId=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
    expect(options.method).toBe('GET');
  });

  it('fetches recurring weaknesses with username selector for guests', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [mockWeakness],
      })
    );

    const result = await fetchRecurringWeaknesses(undefined, 'magnus');
    expect(result).toEqual([mockWeakness]);

    const [url] = vi.mocked(global.fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/weaknesses/recurring?username=magnus');
  });

  it('throws descriptive error on failed discovery trigger', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        json: async () => ({ error: 'Invalid cluster type' }),
      })
    );

    await expect(
      triggerRecurringDiscovery({ accountId: 'uuid' })
    ).rejects.toThrow('Invalid cluster type');
  });
});
