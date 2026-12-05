#!/usr/bin/env node
/*
 * Generates scripts/test-double/e2e-archive-v2.json: a deterministic Chess.com archive for the player
 * `e2e_player`, used by the full-stack E2E suite (issue #911).
 *
 * Why generated: the backend only forms a cluster from at least 10 similar positions, so the test double needs
 * enough similar positions, and the engine only analyses a position it has seen at least 5 times. So the archive is
 * small but built for that: two opening families (Italian Game with the player as White, Sicilian Defense as Black),
 * five games each, identical up to the player's deliberate blunder (a piece moved onto a square an enemy pawn
 * attacks), so that position occurs five times and is a real recurring mistake; the games then continue with seeded
 * random legal moves, so the other positions are similar but varied. The same seed always gives the same file.
 *
 * Game dates are stored as `daysAgo`; server.js turns them into real timestamps relative to the day it starts,
 * so the importer's default period (the last 3 months) always includes them.
 *
 *   node scripts/test-double/generate-e2e-archive.js
 */
const fs = require('fs');
const path = require('path');
const { Chess } = require('../../frontend/node_modules/chess.js');

const PLAYER = 'e2e_player';
const GAMES = Number(process.env.E2E_GAMES || 10);
const SEED = 20260101;

// Opening books by the colour the player has. Each line is a legal sequence from the starting position.
// blunderPly is the 0-based ply at which the player makes the same deliberate blunder in every game of the family.
const FAMILIES = [
  { name: 'Italian Game', eco: 'C54', playerColour: 'w', blunderPly: 8, line: 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O Re1 a6'.split(' ') },
  { name: 'Sicilian Defense', eco: 'B50', playerColour: 'b', blunderPly: 9, line: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5 Nb3 Be7'.split(' ') },
];

const PIECE_VALUE = { q: 9, r: 5, b: 3, n: 3 };

// A move that puts a piece on a square an enemy pawn attacks: the strongest piece first, in move-list order.
function hangingMove(chess) {
  const opponent = chess.turn() === 'w' ? 'b' : 'w';
  const candidates = chess
    .moves({ verbose: true })
    .filter((m) => PIECE_VALUE[m.piece] && !m.captured)
    .filter((m) => chess.attackers(m.to, opponent).some((sq) => chess.get(sq).type === 'p'))
    .sort((a, b) => PIECE_VALUE[b.piece] - PIECE_VALUE[a.piece]);
  return candidates.length > 0 ? candidates[0].san : null;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

const random = rng(SEED);
const pick = (items) => items[Math.floor(random() * items.length)];
const games = [];

for (let i = 0; i < GAMES; i += 1) {
  const family = FAMILIES[i % FAMILIES.length];
  const totalPlies = 24 + (i % 5) * 2 + (i % 2); // 24 to 33 plies, so results vary
  const chess = new Chess();
  const sans = [];
  for (let ply = 0; ply < totalPlies && !chess.isGameOver(); ply += 1) {
    const legal = chess.moves();
    let san;
    if (ply < family.blunderPly && legal.includes(family.line[ply])) {
      san = family.line[ply];
    } else if (ply === family.blunderPly) {
      san = hangingMove(chess) || pick(legal);
    } else {
      // Prefer captures and checks a little so the games stay lively; otherwise any legal move.
      const sharp = legal.filter((m) => m.includes('x') || m.includes('+'));
      san = sharp.length > 0 && random() < 0.35 ? pick(sharp) : pick(legal);
    }
    chess.move(san);
    sans.push(san);
  }

  const playerIsWhite = family.playerColour === 'w';
  // The side that just moved resigns nothing; the side to move after the last ply resigns, unless the game ended.
  let whiteResult = 'resigned';
  let blackResult = 'win';
  let result = '0-1';
  if (chess.isCheckmate()) {
    const whiteWon = chess.turn() === 'b';
    whiteResult = whiteWon ? 'win' : 'checkmated';
    blackResult = whiteWon ? 'checkmated' : 'win';
    result = whiteWon ? '1-0' : '0-1';
  } else if (chess.isDraw()) {
    whiteResult = 'agreed';
    blackResult = 'agreed';
    result = '1/2-1/2';
  } else if (chess.turn() === 'b') {
    whiteResult = 'win';
    blackResult = 'resigned';
    result = '1-0';
  }

  // Clocks on a 3-minute game: a few moves are thought about for much longer than the rest.
  let wClock = 180;
  let bClock = 180;
  const tokens = [];
  const replay = new Chess();
  sans.forEach((san, index) => {
    const white = index % 2 === 0;
    const spent = random() < 0.08 ? 30 + Math.floor(random() * 40) : 1 + Math.floor(random() * 3);
    if (white) wClock -= spent;
    else bClock -= spent;
    const prefix = white ? `${Math.floor(index / 2) + 1}. ` : '';
    tokens.push(`${prefix}${san} {[%clk ${formatClock(white ? wClock : bClock)}]}`);
    replay.move(san);
  });
  tokens.push(result);

  const opponent = `opponent_${String(i + 1).padStart(2, '0')}`;
  const whiteName = playerIsWhite ? PLAYER : opponent;
  const blackName = playerIsWhite ? opponent : PLAYER;
  const date = '2026.01.01'; // replaced by server.js from daysAgo
  const pgn =
    `[Event "Live Chess"]\n[Site "Chess.com"]\n[Date "${date}"]\n[White "${whiteName}"]\n[Black "${blackName}"]\n` +
    `[Result "${result}"]\n[TimeControl "180"]\n[ECO "${family.eco}"]\n\n${tokens.join(' ')}`;

  games.push({
    url: `https://www.chess.com/game/live/${20000000001 + i}`,
    pgn,
    time_control: '180',
    daysAgo: 3 + Math.floor((i * 77) / GAMES), // spread over about the last 80 days, so three monthly archives are used
    rated: true,
    fen: replay.fen(),
    time_class: 'blitz',
    rules: 'chess',
    white: {
      rating: 1500 + (i % 5) * 10,
      result: whiteResult,
      '@id': `https://api.chess.com/pub/player/${whiteName}`,
      username: whiteName,
      uuid: `00000000-0000-0000-0000-${String(i * 2 + 1).padStart(12, '0')}`,
    },
    black: {
      rating: 1450 + (i % 5) * 10,
      result: blackResult,
      '@id': `https://api.chess.com/pub/player/${blackName}`,
      username: blackName,
      uuid: `00000000-0000-0000-0000-${String(i * 2 + 2).padStart(12, '0')}`,
    },
  });
}

const out = { version: '2.0.0', account: PLAYER, seed: SEED, games };
fs.writeFileSync(path.join(__dirname, 'e2e-archive-v2.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`Wrote ${games.length} games for ${PLAYER} to e2e-archive-v2.json`);
