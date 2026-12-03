import { beforeEach, describe, expect, it } from 'vitest';
import {
  activeTabStore,
  clearPersonalAddressState,
  gameAnalysisReturnStore,
  reconcileSessionStorageOwner,
} from '../utils/browserStores';

describe('signing out clears what identifies a person and nothing else', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('removes the personal keys, the return snapshot and the retired filter keys, and keeps sound', () => {
    reconcileSessionStorageOwner('user-1');
    localStorage.setItem('chessecho_username', 'carlsen');
    localStorage.setItem('chessecho_active_account', JSON.stringify({ id: 'a', platform: 'CHESS_COM', username: 'carlsen' }));
    localStorage.setItem('chessecho_active_job', '{}');
    localStorage.setItem('chessecho_puzzle_id', 'some-position');
    localStorage.setItem('chessecho_min_mistake_count', '5');
    localStorage.setItem('chessprobe_active_tab', 'puzzles');
    localStorage.setItem('chessprobe_sound_enabled', 'false');
    gameAnalysisReturnStore.set({ gameId: 'g1', plyNumber: 3, evalLossThreshold: 0.8, timingFilters: ['All'] });

    reconcileSessionStorageOwner(undefined);

    for (const key of [
      'chessecho_username',
      'chessecho_active_account',
      'chessecho_active_job',
      'chessecho_puzzle_id',
      'chessecho_min_mistake_count',
      'chessprobe_active_tab',
    ]) {
      expect(localStorage.getItem(key), key).toBeNull();
    }
    expect(sessionStorage.getItem('chessecho_game_analysis_return')).toBeNull();
    expect(localStorage.getItem('chessprobe_sound_enabled')).toBe('false');
  });

  it('gives a different user nothing of the previous user', () => {
    reconcileSessionStorageOwner('user-1');
    localStorage.setItem('chessecho_puzzle_id', 'their-position');

    reconcileSessionStorageOwner('user-2');

    expect(localStorage.getItem('chessecho_puzzle_id')).toBeNull();
  });

  it('drops a typed-in position from the address but keeps the tab', () => {
    window.history.replaceState(null, '', '/?position=8%2F8#puzzles');

    clearPersonalAddressState();

    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('#puzzles');
  });
});

describe('the last tab is not stored', () => {
  it('opens on the Weakness Library with no tab in the address, and writes nothing when the tab changes', () => {
    localStorage.clear();
    window.history.replaceState(null, '', '/');
    activeTabStore.invalidate();

    expect(activeTabStore.getSnapshot()).toBe('weaknesses');
    activeTabStore.set('import');

    expect(activeTabStore.getSnapshot()).toBe('import');
    expect(localStorage.getItem('chessprobe_active_tab')).toBeNull();
  });
});
