import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAppUrl, isExternalAllowed } from '../src/links';

test('external links: only https on the allow-listed hosts', () => {
  for (const url of [
    'https://chess.com/game/live/1',
    'https://www.chess.com/member/someone',
    'https://github.com/official-stockfish/Stockfish',
    'https://lichess.org/abcdefgh',
  ]) {
    assert.equal(isExternalAllowed(url), true, url);
  }
  for (const url of [
    'http://lichess.org/abcdefgh',
    'https://www.lichess.org/',
    'https://chess.com.attacker.example/',
    'https://evil.example/?next=https://chess.com',
    'https://chess.com@evil.example/',
    'https://github.com:8443/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.equal(isExternalAllowed(url), false, url);
  }
});

test('app navigation: only the exact backend origin', () => {
  const origin = 'http://127.0.0.1:47821';
  assert.equal(isAppUrl('http://127.0.0.1:47821/games?x=1', origin), true);
  assert.equal(isAppUrl('http://127.0.0.1:47822/', origin), false);
  assert.equal(isAppUrl('http://localhost:47821/', origin), false);
  assert.equal(isAppUrl('https://127.0.0.1:47821/', origin), false);
  assert.equal(isAppUrl('data:text/html,hi', origin), false);
  assert.equal(isAppUrl('nonsense', origin), false);
});
