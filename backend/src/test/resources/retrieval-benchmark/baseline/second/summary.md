# Dynamic retrieval benchmark: second corpus (full)

Figures describe retrieval on this Lichess dataset with Depth 16 as the source of truth, not any player's positions.
They are not comparable with #722/#723/#729, which used a Chess.com master corpus and MultiPV 3 first lines.

- Corpus: 5000 positions, 250 queries
- Positions with no depth-10 tokens (unresolved line or no motif): 194, of them queries: 14
- Queries whose R has fewer than 10 positions (fewer positive Depth-16 matches): 0
- Engine: Stockfish 19 by the Stockfish developers (see AUTHORS file), binary SHA-256 `0f83d24cc46d2c66c60f16001af5444873bc112b7d028594513426894c12da19`, bench 2497913
- Depth-10 continuation config hash (engine, UCI options, limits, feature versions): `83c9d71ef228e5051295d2615b43a965d7cf2f7154795c31b480ebc1008f9c0c`
- Searches repeated after an engine time-out (a time-out is never a result): 0
- Reproducibility digest (recall, MRR and MAP of every query and budget): `5ff0af2e0c02206734a6cea9b2a8431089ee815bbb49a4b319dbdf769dd89359`

## Definitions

- System: depth-10 MultiPV 1 continuation tokens (production path, generated this run) in production `DynamicInvertedIndex`;
  candidates C_N = the first N hits for the query's own tokens, same side to move, the query itself left out.
- Reference: exhaustive BM25 over Depth-16 MultiPV 1 tokens, same side, query excluded, ties by score, canonical FEN, id.
  R = its first 10 positive-score positions; best = its first.
- TargetRecall@10 = mean |C_N ∩ R| / 10.
- MRR@1 = mean 1 / rank of best in C_N (0 if absent); "@1" names the single target, not a cutoff.
- MAP@N = mean (1/10) Σ_{i≤N} P@i · rel(i), rel(i) = 1 when the i-th candidate is in R.
- Unique = distinct positions in C_N across all queries. Postings = mean posting entries read per query.
- Latency = warm `retrieveCandidates` wall time after one warm-up pass; reported, never asserted, not reproducible.

## Corpus

| N | TargetRecall@10 | MRR@1 | MAP@N | Unique | Postings | Latency mean ms | Latency p95 ms |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 50 | 9.84% | 0.0293 | 0.0261 | 3651 | 31524 | 2.607 | 5.164 |
| 80 | 13.40% | 0.0297 | 0.0274 | 4061 | 31524 | 2.071 | 3.403 |
| 100 | 15.44% | 0.0299 | 0.0280 | 4221 | 31524 | 2.369 | 4.043 |
| 200 | 23.56% | 0.0304 | 0.0296 | 4559 | 31524 | 2.175 | 3.359 |
| 500 | 40.64% | 0.0310 | 0.0317 | 4762 | 31524 | 1.954 | 3.177 |
| 1000 | 61.24% | 0.0313 | 0.0333 | 4795 | 31524 | 1.830 | 2.812 |

- Index heap (estimate, `estimatedHeapFootprintBytes`): 6103 KB
- Cold-start index build: 42.4 ms (#729's target: 650 ms; context only)

## Motif pools (#607)

Each query ranks only its own 200 candidates by production BM25 over depth-10 tokens of `rootFen`;
a candidate is correct when its puzzle id is in the query's `targetPositives`. Candidates the index does not return
(no shared token) count as not found. The whole pool is ranked, whatever each candidate's side to move, as in #607.

| Hit@1 | Hit@5 | Hit@10 | MRR |
|---:|---:|---:|---:|
| 40.63% | 87.50% | 96.88% | 0.6172 |
