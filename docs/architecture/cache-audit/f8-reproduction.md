# F8 historical replay

Run `python3 -B tooling/performance/f8/compare.py` to classify the [frozen register](f8-gates.csv). Run `python3 -B tooling/performance/f8/replay.py "$ARCHIVE"` against the private [F8 evidence](f8.md) to verify provenance. The replay uses the [C summary](c-summary.py) with the M2 non-browser selection and leaves the archive unchanged. It requires the raw core, edit, paths, scale, probe and failure inputs and the original results.csv in every series.

All four summaries matched byte for byte. All 310 limits matched C and all 1,240 observations matched the register. There were 220 clear comparisons, 41 with at least one baseline breach, 41 with one candidate-only breach and eight with repeated candidate-only breaches.

| Series | Workloads | Summary samples | Additional rejected core requests |
| --- | ---: | ---: | ---: |
| Control 1 | 275 | 33,202 | 720 |
| Candidate 1 | 275 | 33,194 | 728 |
| Control 2 | 275 | 33,205 | 717 |
| Candidate 2 | 275 | 33,203 | 719 |

Counts include warm and first-call workload rows outside the gate subset. Rejections come directly from each raw round. Keep the [original decision and caveats](f8.md). Current performance remains unqualified for every comparison until a matched series with equivalent semantics and fault controls exists. An exploratory current attempt stopped on INVALID_PAGINATION after the count workload because the frozen request uses includeTotal. Retain that incomplete attempt separately.
