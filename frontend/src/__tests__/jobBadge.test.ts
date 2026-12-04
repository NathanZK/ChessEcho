import { describe, expect, it } from 'vitest';
import { jobBadgeText, visibleImportJob } from '../utils/jobBadge';
import type { JobStatusResponse } from '../services/api';

const job = (over: Partial<JobStatusResponse> = {}): JobStatusResponse => ({
  jobId: 'j',
  status: 'PROCESSING',
  gamesImported: 0,
  gamesSkipped: 0,
  ...over,
});

describe('header job badge', () => {
  it('says "Importing games" in plain words, counting the games once there are some', () => {
    expect(jobBadgeText(job({ status: 'QUEUED' }), null)).toBe('Importing games');
    expect(jobBadgeText(job({ gamesImported: 1100, gamesSkipped: 100 }), null)).toBe('Importing games: 1,200');
  });

  it('gives an analysis its percentage', () => {
    expect(jobBadgeText(null, { state: 'RUNNING', positionsAnalysed: 120, positionsTotal: 300 })).toBe('Analysing 40%');
    expect(jobBadgeText(null, { state: 'RUNNING', positionsAnalysed: 0, positionsTotal: 0 })).toBe('Analysing 0%');
  });

  it('shows both in one badge', () => {
    expect(jobBadgeText(job(), { state: 'RUNNING', positionsAnalysed: 1, positionsTotal: 3 })).toBe('Importing games · Analysing 33%');
  });

  it('shows nothing once a job has ended', () => {
    expect(jobBadgeText(job({ status: 'COMPLETED' }), { state: 'STOPPED' })).toBeNull();
    expect(jobBadgeText(job({ status: 'FAILED' }), { state: 'ANALYSED' })).toBeNull();
    expect(jobBadgeText(null, null)).toBeNull();
  });

  it('shows a record only to a settled session that owns it', () => {
    const mine = job({ accountId: 'a' });
    expect(visibleImportJob(mine, 'unauthenticated', undefined)).toBe(mine);
    expect(visibleImportJob(mine, 'authenticated', 'a')).toBe(mine);
    expect(visibleImportJob(mine, 'authenticated', 'b')).toBeNull();
    expect(visibleImportJob(mine, 'authenticated', undefined)).toBeNull();
    expect(visibleImportJob(mine, 'loading', undefined)).toBeNull();
    expect(visibleImportJob(mine, 'error', undefined)).toBeNull();
  });
});
