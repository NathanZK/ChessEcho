# Dynamic Retrieval Baseline (#823)

## Status

Recorded baseline for **dynamic** similar-position retrieval, from the manually triggered benchmark added in #823.
It is the reference #816 compares against. Structural retrieval is #962.

## What is measured

- **System under test:** production `DynamicInvertedIndex` over depth-10 MultiPV 1 tokens, generated on every run by
  the production continuation path (`DynamicContinuationCoordinator.resolveTacticalContinuation` with its default
  limits; tokens only for a resolved line, as `JpaPersonalDynamicCorpusProvider`). Each query uses its own tokens and
  side to move; the query itself is left out of its candidates. The engine is the pinned Stockfish 19 below, not the
  unpinned package production's `backend/Dockerfile` installs, so tokens on a deployed host can differ.
- **Source of truth:** exhaustive BM25 over Depth-16 MultiPV 1 tokens (`StockfishService.analyzeFullPv` at depth 16,
  tokens by `DynamicTacticalScorer.extractDynamicTokens`), same side to move, query excluded, ties by score, canonical
  FEN, id. R = its first 10 positions; best = its first.
- **Metrics** (each definition is also printed in every run summary), at candidate budgets N = 50, 80, 100, 200, 500,
  1000: TargetRecall@10 = |C_N ∩ R| / 10; MRR@1 = 1 / rank of best in C_N (0 if absent); MAP@N =
  (1/10) Σ_{i≤N} P@i · rel(i); unique candidates; postings visited; index heap estimate; cold build and warm query
  latency after three warm-up passes (reported, never asserted). The recorded `summary.md` files say "one warm-up
  pass"; that line was wrong, and three passes is what ran.
- **Motif pools (#607):** each of 32 queries ranks its own 200 Lichess puzzle candidates by the same index over
  depth-10 tokens of the canonical `rootFen`; a candidate is correct when its puzzle id is in `targetPositives`.
  Candidates sharing no token with the query are not returned by the index and count as misses, where #607 also ranked
  zero-score candidates; the motif figures are therefore close to, but not strictly comparable with, #607's.

The figures describe retrieval on these Lichess datasets with Depth 16 as the truth, not any player's positions. They
are **not comparable** with #722/#723/#729, which used a Chess.com master corpus and the first line of MultiPV 3
searches.

## Data and engine

| | Main corpus | Second corpus |
|---|---|---|
| Source | Lichess open database 2025-06 (CC0), first 177 MB decompressed | 2025-07, first part; 86 FENs already in main dropped |
| Positions / queries | 10,000 / 250 (seed 823) | 5,000 / 250 (seed 824) |
| Side to move (w / b) | 5,025 / 4,975 | 2,502 / 2,498 |
| Phase (opening / middlegame / endgame) | 2,350 / 5,700 / 1,950 | 1,225 / 2,750 / 1,025 |
| Largest ECO family | B0, 14.0 % | B0, 12.3 % |

The sampling rule, the amount read, provenance and the engine record are in each corpus's `manifest.json` under
`backend/src/test/resources/retrieval-benchmark/`. Engine: Stockfish 19 (`sf_19`
`stockfish-linux-x86-64-universal.tar.gz`, tarball SHA-256 pinned in the workflow), binary SHA-256
`0f83d24cc46d2c66c60f16001af5444873bc112b7d028594513426894c12da19`, `bench` 2497913. Depth-10 continuation config hash
`83c9d71ef228e5051295d2615b43a965d7cf2f7154795c31b480ebc1008f9c0c`. The main corpus was built twice on different
runners with byte-identical files.

## Results

Main corpus, GitHub runs 47504144295 and 47504178418 (identical apart from latency). Reproducibility digest
`b128730c285231e16de25c629884799f69671bd38783b420c551a66222cbefba`.

| N | TargetRecall@10 | MRR@1 | MAP@N | Unique | Latency mean / p95 ms |
|---:|---:|---:|---:|---:|---:|
| 50 | 6.28 % | 0.0175 | 0.0134 | 5,463 | 9.2 / 13.6 |
| 80 | 7.96 % | 0.0177 | 0.0139 | 6,652 | 9.1 / 12.7 |
| 100 | 9.64 % | 0.0179 | 0.0144 | 7,132 | 9.3 / 13.2 |
| 200 | 16.12 % | 0.0182 | 0.0156 | 8,338 | 8.9 / 12.5 |
| 500 | 27.56 % | 0.0186 | 0.0167 | 9,206 | 9.1 / 13.3 |
| 1000 | 42.72 % | 0.0188 | 0.0176 | 9,488 | 9.1 / 12.7 |

Postings visited: 64,774 per query on average (the whole traversal, independent of N). Index heap estimate 12.0 MB; cold build
79 ms. 382 positions (15 of them queries) have no depth-10 tokens (unresolved line or no motif); every query has a full
R of 10.

Second corpus, run 47504162060. Digest `5ff0af2e0c02206734a6cea9b2a8431089ee815bbb49a4b319dbdf769dd89359`.

| N | TargetRecall@10 | MRR@1 | MAP@N | Unique |
|---:|---:|---:|---:|---:|
| 50 | 9.84 % | 0.0293 | 0.0261 | 3,651 |
| 100 | 15.44 % | 0.0299 | 0.0280 | 4,221 |
| 200 | 23.56 % | 0.0304 | 0.0296 | 4,559 |
| 1000 | 61.24 % | 0.0313 | 0.0333 | 4,795 |

The smaller corpus gives higher figures at every N, most likely because a budget is a larger share of half as many
positions; the shape (recall rising steadily with N while MRR@1 and MAP stay low) carries over.

Motif pools (both runs): Hit@1 40.63 %, Hit@5 87.50 %, Hit@10 96.88 %, MRR 0.6172.

Full summaries and per-query results (R, the first 20 candidates and the metrics of every query at every N) are under
`backend/src/test/resources/retrieval-benchmark/baseline/`.

## Re-run and compare

1. Actions → **Retrieval Benchmark** → Run workflow on the commit to test, with `task = benchmark`,
   `corpus = main` (or `second`) and `size = full`; or
   `gh workflow run retrieval-benchmark.yml --ref <branch> -f task=benchmark -f corpus=main -f size=full`.
   A full main run takes about 45 minutes; a `trial` run (20 queries) about 2 minutes.
2. Compare the run summary with `baseline/<corpus>/summary.md`:
   - **Same reproducibility digest:** every query's recall, MRR and MAP is unchanged.
   - **Different digest, same depth-10 config hash and engine bench:** retrieval itself changed (index, tokenizer,
     scoring); compare the tables, and `per-query.jsonl` with `baseline/<corpus>/per-query.jsonl.gz` for paired
     per-query differences.
   - **Different config hash:** the continuation settings or feature versions changed, so depth-10 tokens differ.
3. A run fails rather than report figures when a dataset file does not match its manifest, the engine binary SHA-256
   or `bench` differs from the recorded one, or a search still times out after two repeats (the repeat count is
   printed; a search is deterministic, so a repeat gives the value the stalled search would have given).

Rebuilding a dataset (`task = build-dataset`) is only needed when the dataset or Depth-16 definition changes; a new
build is committed after review and makes this baseline obsolete.
