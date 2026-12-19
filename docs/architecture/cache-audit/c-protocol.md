# C measurement protocol

Frozen before core measurements on c7e04bd8489b1b01e954f8224b2a3621875fc64e.
Separate write, scaling and UI protocols specify their own cells. Serialize timed jobs with flock on the private evidence directory's bench.lock.

Intel i3-10105 3.70 GHz, nproc 8, no cgroup CPU/RAM cap, free -m 6935 MiB total, 3957 available at inventory, swap in use. Node 26.13.1, Vite+ coverage aliases. Loopback PG 18.7 port 55354 max_connections 100 shared_buffers 16384 pages work_mem 4096 KiB synchronous_commit and fsync on. Redis 8.0.5 port 56355 and Valkey 9.0.6 port 56356. Existing disposable services, random namespaces and secrets, no flush. No cold disk, GC, scheduler or frequency control.

Core cells use B differential fixture, 1000/10000/100000 authors with numeric string IDs and Name prefix, one bilingual landing with two ordered editors and 12 en briefs sharing two authors (10 published). Analyze after seed. Main matrix at 1000, size controls for count/deep page. One worker, PG pool 2. Disabled / memory (64 entries, 16 MiB) / Redis / Valkey. TTL 60000 ms with normal jitter, 262144 byte cap, 500 ms timeout. Three fresh App rounds, cyclic provider order. Material cells fixed work, not fixed wall clock. First call separate then 4 warmups then 40 serial samples. Reference full output equality against disabled except variable IDs and concurrent writes (validate the selected stable name for the requested ID, write distinct last record). Pair issues two sequential requests from one function. Cold provider keys distinguished from cold process.
Reuse at 1k, 160 ID requests after four warmups per round. LCG 1664525/1013904223 seed 17, uniform 128, Zipf exponent 1 ranks 1–128, hot 4, sequential cycle 32 and unique ranges. Pool staircase 1/2/4/12/1 clients x 16 operations per client. Mixed 4 clients x 40 with one write per 20/5/2 operations, same-model irrelevant updates drive invalidation. Sustained memory churn 30 s sampled every second. B socket cut and stalled traffic three trials each, six concurrent fallbacks, test deadlines 300 s per probe.
Report nearest rank p50/p95, p99 only at >=1000 samples, per-round range and median of round statistics. Closed loop elapsed throughput includes harness costs, individual timers exclude checks. Preserve slow samples and all failures. Abort and retain failed attempts on wrong semantics, unexpected exceptions, broken setup, timeouts or failed teardown. Rerun complete affected series after documented harness correction. No unstated outlier removal. Do not equate driver calls with wire RTT. Use existing B controls and R1 repaired code only.
Fixture correction before full rerun: zero-padded numeric doc_ TypeIDs required for relationships. Initial 12-client overload returned QUERY_LIMIT, preserved core2.log and partial2. Retain all such rejections separately in overload only. Disable spies during sustained run to avoid spy retention.

Additional cells fixed before execution. Supersede netem (permission denied) with local TCP proxy delaying actual inbound chunks by 0/5 ms separately, three rounds x 10 after two warmups. Measure delivered chunk delay. Process profiles one serial reader per worker, one pool 2 versus two pools 1 or 2 each. B authors fixture 1000 names, five warmups then 40 samples x three rounds per worker. SDK over actual handler via fetch adapter, same dataset, 5 x 20 after five warmups, single, page 25/100. Forced B L1 once. Extend A probe with 4 clients x 40 transactions in same and alternating two-model order per variant, no forced slot allocation. Preserve ON/OFF/OFF/ON. Roll back unexpected errors and fail cell. Use probe.sh to include writers in both experiments. Preliminary single-table derivative excluded as incorrect topology.

Dashboard supplement uses a clone of the prior isolated English browser fixture (two articles), current workspace dist, rebuilt site, Chromium, loopback only. Five new browser contexts, each login then article list, detail and repeat list, no forced GC. Record visible readiness, request starts, completed transfer sizes where available and JS heap.

Supplement after mixed results. Three rounds per provider, 10 individual editorial cycles per round after fixture creation, 10 version-evidence bypass reads, 10 composed duplicate reads. TTL 5000 ms, 5500 ms expiry check, memory 64. Track physical keys written through the actual provider and server MEMORY USAGE where available. Repeat L1 with timing captured to file. Browser uses dev mode after production login correctly required unavailable email configuration. Reject initial Vite dependency optimization reload errors; report separately.

## Replay

From a built workspace at the baseline with the C files present (or the C merge with identical runtime), set the three private loopback endpoint variables as for B. Locally use source ~/aonida154/env and export B_VALKEY with the Valkey port substituted for Redis. Never log the URLs. Use an empty owner-only D. The original D is ~/aonida154c. Do not reuse it for replay.

```bash
set -eu
umask 077
export D="$(mktemp -d)"
a=docs/architecture/cache-audit
mkdir "$D/mut"
git ls-files -z | rsync -a --from0 --files-from=- . "$D/mut"
for p in node_modules packages/{aonida,modules,sdk,cli,mcp}/{node_modules,dist}; do
  if test -d "$p"; then ln -s "$PWD/$p" "$D/mut/$p"; fi
done
flock "$D/bench.lock" bash "$a/c-run.sh"
for job in scale paths fault write edit l1; do
  flock "$D/bench.lock" bash "$a/c-extra.sh" "$job"
done
# Run c-ui.txt before aggregating
root=$PWD
(cd "$D" && python3 "$root/$a/c-summary.py" >results.csv)
```

See c-scale-manifest.json, c-write-manifest.json and c-ui-manifest.json for the initial subplans. The dated execution context is the local machine clock only. The supplemental settings above supersede the corresponding exploratory plans. Child workers inherit private environment variables. Keep D private. No production source edits. Assertions run in Vite+ probes, not a standalone server load generator. Tooling, editor and other OS activity can affect all timings. Browser ran between edit and l1. Short runs include code warming and GC. Harness equality checks contribute to throughput and for ID distributions to latency. Dataset setup and first App startup are outside the timed cells.
