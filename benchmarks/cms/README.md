# Stage 12 measurement protocol

Before collection, reserve a private PostgreSQL cluster on loopback with default durability, C locale, UTF8, pg_stat_statements preloaded and one database per participant. Do not point these scripts at a shared cluster. Use the same Linux host and Node 26.13.1 for measured processes. Run only one participant at a time. Use Bun 1.4.5 for isolated frozen installation. No CDN, UI rendering or external services. Stop on incorrect results. Keep rejected trials and their reason separate from valid observations.

Participants are Stage 11 f1f561c3931d59b674c5a9d00b8364f482fa251e, Payload 3.96.0 (bbcfa00a87a314b8dd59f37e160c7c41963993af), and separately Payload 4.0.0-beta.14 (a493e60a77e9116b29bd9ff026641f48b6184336). Sources are the [npm registry](https://registry.npmjs.org/-/package/payload/dist-tags) and [release tags](https://github.com/payloadcms/payload/tags). Use production modules, no development server in measurement. Set the main pool to five. Report ancillary connections separately. SQL is a reference floor on each physical schema.

Use seed 17 and a deterministic ordinal to produce 1k, 10k and 100k products with padded unique slugs, skewed groups, optional variable text and stable order. Keep a smaller editorial graph with publication, locales and relationships. Measure fixture work separately. Extend to 1M only after assessing remaining disk, RAM and run cost. Verify ordered values and counts against generated expectations before and during samples. Keep public, authorized, direct SQL and framework-only results separate. Compare matching projections only. Report access, indexing, metadata, history and transaction differences. Never rank different guarantees together.

Use fresh processes in three rounds, rotating first participant and reversing order across scales. Measure startup separately, including first lookup. Preserve warm OS and PostgreSQL caches, with no global eviction. Warm each operation before collecting a fixed number of completions. Record exact sample count, elapsed time, latency, success, bytes where relevant, CPU and RSS. Use nearest-rank p50 and p95 within runs and median and range across runs. Suppress p99 below 1,000 observations per run. Treat short runs as descriptive. No composite score.

Run closed-loop clients at 1, 5, 10, 25, 50 and 100 where feasible. Report achieved throughput and queueing under bounded concurrency only. Closed loop omits arrivals during stalls and cannot establish open-loop capacity or an SLO. Check client overhead against a trivial endpoint, inspect resource pressure and repeat a light probe after load. Isolate write keys, preserve cardinality across trials and read back effects. Keep contended trials separate. Collect SQL diagnostics, plans and profiles separately from timed trials. For confirmed defects repeat identical workloads on rebuilt code and protect structural invariants, never a CI wall-clock threshold.

## Reproduce

Use Bash on a private single-user Linux host with Git, Python 3, OpenSSL, GNU time, Node, Bun and PostgreSQL 18 tools including the contrib extensions. Reserve port 55443. The cluster uses loopback trust for synthetic data. Do not run on a shared machine. Each source tree below is an archive outside the checkout. The build, installs and generated migrations must stay there. Use absolute paths without spaces. Run from the repository root.

```bash
set -euo pipefail
export ROOT=$(mktemp -d)
export P=$(pg_config --bindir)
export WORKSPACE="$ROOT/source"
mkdir "$WORKSPACE"
git archive f1f561c3931d59b674c5a9d00b8364f482fa251e | tar -xf - -C "$WORKSPACE"
(cd "$WORKSPACE"; unset DATABASE_URL; bun install --ignore-scripts --frozen-lockfile; bun run build)
bash benchmarks/cms/prepare.sh
source "$ROOT/env"
bash benchmarks/cms/footprint.sh
bash benchmarks/cms/rounds.sh
```

Preparation provisions only empty databases. The shell checks ownership, generates temporary credentials and provisions one administrator. Schema push is confined to Payload setup. Subsequent processes use production mode. The maintainer bootstrap uses the built host for login and HTTP wiring. Model declarations, App calls and Content queries use public contracts. Keep the environment file, database, session and full logs private. Do not commit generated projects.

For independent execution choose a prepared directory and its current size. For example after the 1k load run `(cd "$ROOT/stable"; NODE_ENV=production node runner.mjs check 1000 1)`. The modes are seed, graph, load, check, run, diagnose, pressure, editorial, arrivals and profile. Use the trial wrapper for writes, native features, extra probes and the million-row extension. Run the fixed-rate block on a separate fresh 1k setup after loading each product table and before increasing its size. It uses a separate client and intended arrival times.

```bash
mkdir -p "$ROOT/raw"
for v in app stable beta; do
  (cd "$ROOT/$v"; NODE_ENV=production node runner.mjs load 1000 0)
done
for r in 1 2; do
  order="app stable beta"
  if [[ $r == 2 ]]; then order="beta stable app"; fi
  for v in $order; do
    (cd "$ROOT/$v"; NODE_ENV=production node runner.mjs arrivals 1000 "$r") >"$ROOT/raw/$v-arrivals-$r"
  done
done
participants=(app stable beta)
for r in 1 2 3; do
  for i in 0 1 2; do
    v=${participants[$(((r+i-1)%3))]}
    (cd "$ROOT/$v"; NODE_ENV=production node runner.mjs editorial 1000 "$r") >"$ROOT/raw/$v-editorial-$r"
  done
done
(cd "$ROOT/app"; /usr/bin/time -f '%e %M' -o "$ROOT/consumer-time" bun node_modules/.bin/aonida build)
```

Archive this separate run's raw files before stopping the 1k instance. Use the same port for each independent setup, one at a time. Combine the raw directories by unique filename for the final report.

On the 100k cluster, use the commands below. Each write or supplemental trial clones the corresponding database and drops its own clone on exit. Keep all other connections closed during cloning. The SQL plan file has three reference plans per participant and two additional aonida page shapes. The plan output is a sequence of JSON arrays.

```bash
export PGHOST=127.0.0.1 PGPORT=55443 PGDATABASE=postgres
for v in app stable beta; do
  flag=false
  if [[ $v == app ]]; then flag=true; fi
  psql -XAt -v ON_ERROR_STOP=1 -v aonida="$flag" -d "stage12_$v" -f benchmarks/cms/plans.sql >"$ROOT/$v-plans"
  bash benchmarks/cms/trial.sh "$v" extra >"$ROOT/raw/$v-extra"
  bash benchmarks/cms/trial.sh "$v" extended 1000000 >"$ROOT/raw/$v-million"
done
for r in 1 2 3; do
  for v in app stable beta; do
    bash benchmarks/cms/trial.sh "$v" writes 100000 "$r" >"$ROOT/raw/$v-writes-$r"
  done
done
bash benchmarks/cms/trial.sh app native >"$ROOT/raw/app-native"
(cd "$ROOT/app"; NODE_ENV=production node runner.mjs profile 100000 1) >"$ROOT/raw/app-profile"
```

For the correction use the same databases and declarations. Change only the compiled framework used by the host. The baseline package supplies unchanged model constructors. Inspect process exit codes before aggregating. The report script also accepts the tracked JSONL file to regenerate the CSV. For pressure trials it requires a recovery probe to include a run in the summary.

```bash
export WORKSPACE="$ROOT/optimized"
mkdir "$WORKSPACE"
git archive fe3250b3908eb75b266c3412369d281bd471d96d | tar -xf - -C "$WORKSPACE"
(cd "$WORKSPACE"; unset DATABASE_URL; bun install --ignore-scripts --frozen-lockfile; bun run build)
cp benchmarks/cms/app/host.mjs "$WORKSPACE/"
(
  cd "$ROOT/app"
  export NODE_ENV=production
  node runner.mjs diagnose 100000 0 >"$ROOT/raw/optimized-diagnose"
  for r in 1 2 3; do node runner.mjs run 100000 "$r" >"$ROOT/raw/optimized-$r"; done
  node runner.mjs profile 100000 1 >"$ROOT/raw/optimized-profile"
)
python3 benchmarks/cms/report.py "$ROOT/raw" "$ROOT/results"
```

For each temporary root, confirm `psql -h 127.0.0.1 -p 55443 -d postgres -Atc 'show data_directory'` matches `$ROOT/data`. Stop only that instance with `"$P/pg_ctl" -D "$ROOT/data" stop -m smart`. Retain reviewed measurements separately, then remove the private temporary root, including its credentials. Never remove the canonical checkout. See the [assessment](../../docs/architecture/comparative-performance.md).
