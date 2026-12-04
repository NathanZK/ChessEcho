import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPuzzleContinuation } from '@/services/api';

const respond = (fen: string, moves: string[]) =>
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ fen, candidates: moves.map((move) => ({ move })) }) }));

describe('fetchPuzzleContinuation move notation', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('turns the engine\'s coordinate moves into SAN against the requested position', async () => {
    const fen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    respond(fen, ['g1f3', 'f1c4', 'Nc3']);
    const response = await fetchPuzzleContinuation(fen);
    expect(response?.candidates.map((c) => c.move)).toEqual(['Nf3', 'Bc4', 'Nc3']);
  });

  it('keeps the promotion piece, and leaves a move it cannot play as it came', async () => {
    const fen = '8/P6k/8/8/8/8/7K/8 w - - 0 1';
    respond(fen, ['a7a8n', 'a1a2']);
    const response = await fetchPuzzleContinuation(fen);
    expect(response?.candidates.map((c) => c.move)).toEqual(['a8=N', 'a1a2']);
  });
});
