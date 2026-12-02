#!/bin/sh
# Deterministic engine double for the full-stack E2E suite: the real Stockfish bundled in the backend image,
# capped at depth 10 (the depth the backend needs for its stored continuations) on one thread. Every `go depth N` is rewritten to the cap, so analysing the
# dozens of positions of the E2E archive takes seconds, and a fixed depth on one thread gives the same answer
# every run. The mock-only guard in the backend accepts this path because it lives under test-double/.
DEPTH_CAP="${E2E_STOCKFISH_DEPTH:-10}"
awk -v cap="$DEPTH_CAP" '
  /^go depth / { print "go depth " cap; fflush(); next }
  /^quit/ { print; fflush(); exit }
  { print; fflush() }
' | stockfish
