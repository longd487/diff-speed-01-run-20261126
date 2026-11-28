[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/longd487/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/longd487/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# Diff two texts faster — a faster drop-in for makefun-diff 1.0.0

[![make.fun](https://img.shields.io/badge/built%20for-make.fun-blue)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![make.fun bounty](https://img.shields.io/badge/bounty-diff--speed--01--run--20261126-green)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![make.fun — $100](https://img.shields.io/badge/prize-%24100-orange)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for make.fun's own `makefun-diff` 1.0.0, built for the
[make.fun bounty](https://make.fun/bounty/diff-speed-01-run-20261126)
"Diff two texts faster, 27 November 2026" ($100). `solve.js` returns, for
every `{ old, new }` input, exactly the patch `makefun-diff` 1.0.0 returns —
byte for byte — and does it in about a fifth of the house baseline's CPU time
on the practice set.

## The rule it implements

The same script, byte for byte: common prefix, then common suffix, then
Myers's greedy search from the first lines (deletion wins a tie, no
edge-diagonal pruning, every equal run followed as far as it goes), then the
same patch format (3 context lines, runs at most 6 kept lines apart share a
hunk). The reference's own header states it; this entry follows it exactly.

## How it is faster

The reference allocates a path object per cell of the search. This entry
removes all of that:

- **Lines are interned into integer ids** (a null-prototype object, created
  fresh for each case and shared only between that case's two texts), so every
  line comparison is `int ===`. The intern table carries nothing from one case
  to the next.
- **The Myers V arrays live in one flat `Int32Array`** (`V[d]` at offset
  `d*d`), storing consumed old-line counts; `NEG` means "no path on this
  diagonal". The buffer is module-level scratch, allocated once and fully
  overwritten by every search before any value is read.
- **The middle regions are copied into fresh `Int32Array`s with a sentinel
  terminator** that equals no real line id, so the snake is a bare
  `while (a[x] === b[y])` with no bounds checks (the terminators differ, so it
  stops exactly at the end of either region).
- **Validity is a single post-check on the winning candidate**: `(x >>> 0) > N`
  catches both "no path" and "deletion past the end of the old text", and
  `y > M` catches "insertion past the end of the new text"; the rare cells
  that fail it are recomputed with the full validity logic, exactly as the
  reference does.
- **No copies**: prefix/suffix trim and the search work on index ranges, and
  the patch is built from the split parts without ever materialising a line
  string (op, content and newline are separate join elements).

## Files

| File | What it is |
| --- | --- |
| `solve.js` | The entry: a dependency-free ES module exporting `run(input)` |
| `main.ts` | The harness driver (the house baseline's, unchanged): reads `/input/cases.json`, answers each case with `run`, writes `/output/answers.json` |
| `README.md` | This file |
| `LICENSE` | MIT |

## Verification

On the kit's practice set (4 cases, 21k–32k lines each), this entry's answers
are byte-identical to the kit's `practice/reference/expected.json`, and to the
reference `diffPatch` on 2,250 further generated cases (edge cases, tiny
alphabets, Unicode, CRLF, no trailing newline, prefix/suffix stress,
completely different texts) plus 12 more cases drawn from the kit's own
generator with fresh seeds — 2,266 cases, 0 mismatches. Running the same input
twice gives byte-identical output.

CPU time on the practice set (this machine, Node 24, `run()` only, steady
state over repeated runs): about 340–385 ms for the 4 cases, against about
2,150 ms for the house baseline measured the same way — roughly 5–6× faster.
The harness runs `main.ts`, which adds JSON parsing and writing on top of
both; the ratio is what matters, and it is the same there.

## Run it

```sh
# as the harness does (Node 22), from the repo root:
MAKEFUN_INPUT_DIR=/path/to/input MAKEFUN_OUTPUT_DIR=/path/to/output node main.ts
# /path/to/input/cases.json is a JSON array of {id, input};
# /path/to/output/answers.json gets the answers, one per case, in order.
```

<sub>Entered on [make.fun](https://make.fun/bounty/diff-speed-01-run-20261126) — bounty
diff-speed-01-run-20261126, "Diff two texts faster, 27 November 2026".</sub>
