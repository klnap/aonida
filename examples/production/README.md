# Private container qualification and paired restore

Disposable Linux example only. Use Bash, OpenSSL, GNU tar, sha256sum, Node 26, Bun 1.4.5, Docker Engine and Compose. Use the same architecture for the Linux Bun executable and the Node image. Prepare local images for node:26.13.1-bookworm-slim, postgres:18, redis:7-alpine and axllent/mailpit:v1.27.4. The build needs package registry access. No runtime service publishes a host port. Use a fresh private directory and unique tags. Do not copy real data or credentials into the build context.

From the workspace root after a frozen installation and workspace build, run in a dedicated Bash shell. On WSL with native Docker Desktop set `export ENGINE=docker.exe WSLENV=IMAGE:BUILDER:PROFILE:${WSLENV:-}` first. Leave Docker contexts unchanged.

```bash
set -euo pipefail
repo=$PWD
work=$(mktemp -d)
prefix=ax151$(openssl rand -hex 5)
export IMAGE=$prefix:runtime BUILDER=$prefix:project PROFILE=C Q=${prefix}a
(cd packages/aonida && bun pm pack --filename "$work/aonida.tgz")
cd "$work"
bash "$repo/examples/production/build.sh" "$work/aonida.tgz"
cd context
source trial.sh
fresh
bootstrap
serve
probe seed
probe check
```

The build imports starter history, the reviewed fixture migration and Orders owner history. Keep the matching tarball, lockfile, image IDs, configuration, migration histories and tags for recovery. Never send this directory as a build context after initialization. It now contains private keys and may hold backups. Build again only in another fresh directory.

- **A** starts PostgreSQL, Mailpit, a single production listener and TLS proxy. **B** adds one PostgreSQL Jobs worker, Polish publication and a schedule. **C** adds Orders, a second listener and proxy, two BullMQ workers in total and ephemeral Redis. Select the profile and a new Q before sourcing trial.sh. Use the functions to select services. A bare Compose up can start the wrong topology.
- The one-time project container migrates, then initializes on development loopback with synthetic credentials. Only the test client drives the private network. The production listeners stay on loopback. Each proxy shares its listener's network namespace. The canonical origin is https://cms:8443. The second probe routes to peer with the same Host and TLS name. Replace a listener and its proxy together. The test edge requires declared body lengths and rejects transfer encoding. A site must enforce streaming limits, timeouts, trusted client addresses, routing, certificate rotation and abuse controls.
- The fresh-volume helper initializes numeric UID/GID 1000 on empty volumes only. The runtime has a read-only root, a 64 MiB temporary mount and a shared writable Media volume. Preserve existing ownership on restore. Check permissions with the actual worker and HTTP users. Never recursively change an existing user volume. The fixture shares synthetic secrets across trusted containers. Use per-service secrets and an independently protected mailbox in a real installation. The callback denies operator recovery.
- Test helpers assume one isolated operator. Wait for business completion if a slow host has not finished seed work. Inspect actual job and workflow state before repeating any write. Never repeat seed after an uncertain response.

## Optional C drills

Run the following before backup. The reconnect drill interrupts this fixture’s Redis. The read-only drill replaces the peer and verifies a single staged reservation after a failed upload. Only this isolated negative test uses a one-second reconciliation grace after confirming there are no active uploads. Keep the default one-hour grace for ordinary maintenance and investigate unresolved issues. Avoid simultaneous fault and load tests.

```bash
reconcile
source reconnect.sh
source readonly.sh
probe logout
probe login
probe upload
probe delete
```

For a separate sustained run on an idle seeded C installation, start `bash sample-db.sh >db.csv` in the same environment in a second shell. Feed soak.mjs to the client and collect samples before stopping services.

```bash
"$engine" exec -i "$Q-client-1" sh -ec 'export DATABASE_URL="postgres://cms:$(cat /keys/db)@db/cms"; exec node --input-type=module' <soak.mjs >loadlog
for service in cms peer worker worker2; do
  "$engine" inspect "$Q-$service-1" --format '{{.State.StartedAt}}' >"$service.start"
  "$engine" exec "$Q-$service-1" cat /tmp/process.csv >"$service.csv"
done
```

## Verified recovery drill (C)

1. Close admission to writers, administrative clients and scheduled invocations. Wait for in-flight uploads, edits and transfers to settle. Stop worker polling, scheduled triggers and outbound consumers. Reconcile interrupted external effects by stable IDs. In this private fixture the only driver is the synchronous client. Leave it idle after deliberately queuing work below. The helper stops ingress and application processes, checks exit codes and verifies no other database clients. Abort if another writer can still reach either store.
2. Keep the pause through dump, object archive and checksums. Protect the backup as sensitive, authenticate its manifest separately and escrow secrets and encryption keys separately. This tiny fixture uses unencrypted local storage and an in-memory SQL aggregate for comparison. Use scalable checksums and encrypted snapshots for real data. Only restore trusted artifacts. A partial backup is unusable.
3. Restore into new volumes and a new database. Reuse the auth secret, receipt encryption key and test password, rotate database, setup and TLS material. Match other service credentials, encryption versions and provider IDs in real deployments. Do not start workers until comparisons and downstream reconciliation pass. No external delivery targets exist here.

```bash
dc stop worker worker2
probe pending
backup "$PWD/paired"
original=$Q
export Q=${prefix}b
source trial.sh
restore "$PWD/paired" "$PWD/$original/keys"
dc up -d project
run project bun run aonida migration:status --json
run project bun run aonida doctor --json
dc stop project
```

4. Check for up-to-date histories, expected worker absence and no unexpected errors. The restore helper compares sorted hashes and counts of populated tables and SHA-256 of stored files before admission. Reconcile downstream acknowledgements before enabling workers. Keep traffic isolated while testing. A failed comparison requires investigation on the preserved source and a fresh destination.

```bash
serve
probe login
probe check
probe write
reconcile
probe upload
probe delete
sql "select status,count(*) from aonida_jobs.cms_job_execution group by status"
sql "select status,count(*) from aonida_workflows.workflow_run group by status"
sql "select status,count(*) from aonida_outbox.content_outbox_delivery group by status"
```

5. Confirm the pre-backup pending square completed with 6241, the workflow created its author, the shipped order remains shipped, the delivery remains accepted and EN/PL publications still resolve the original author and image. Investigate any extra attempts before admitting traffic. For this disposable trial, clean up after recording results.

```bash
dispose
export Q=$original
source trial.sh
dispose
"$engine" image rm "$IMAGE" "$BUILDER"
```

Keep only protected evidence and approved backup material. Never publish the trial keys, dumps, cookies, mail or build context. See the [qualification record](../../docs/architecture/outstanding-qualification.md) for limitations.

## Runtime distribution and verification

The project image owns source, Bun, type checking inputs and the build toolchain. Use it for migration and maintenance commands. The Node runtime serves the compiled project and runs workers. The server stage follows installed production dependencies, optional packages and peers from the fixture, preserving nested resolution. It skips selected direct browser and build dependencies, TypeScript declarations and JS source maps. It keeps runtime dependencies even when the browser also uses them, plus top-level notices from omitted packages under /app/notices. This selection is specific to the compiled fixture. Revisit it on dependency, configuration or provider changes. Run all three profiles, the browser check and restore against the resulting image before adoption. Keep the matching builder for diagnostics and source maps.

From a new context after sourcing trial.sh, run `source inspect.sh` once. It compares an instrumented rebuild with the unmodified Dashboard and records Vite license text, installed build and runtime paths and their intersection with the bundle. Keep the generated evidence private for review. Root notice detection and version matches cannot establish redistribution rights. The soak driver now ships one distinct order per minute including warm-up. Compare the increase in accepted deliveries and persisted shipped orders with completed windows.

Inspection writes a CycloneDX 1.6 application BOM to `application.cdx.json`. Run
`node sbom.mjs` beside `distribution.tsv` and `runtime-graph.json` to reproduce it.
Validate locally with `cyclonedx validate --input-file application.cdx.json --input-version v1_6 --fail-on-errors`
(CycloneDX CLI 0.33.1). Check `sha256sum -c inspection.sha256` in the same directory.
The root and installed manifest edges follow the fixture's production selection and
path resolution, including present optional and peer dependencies. Missing optional
dependencies and absent peers add no edge. Aliases and linked installs are unsupported.
Runtime nodes must agree with the builder inventory. A different layout requires review.
Dashboard-only matches are conservative component evidence with unknown edges.
The graph does not attest dynamic imports, licenses, provenance or release readiness.
Keep OS, binary and Dashboard evidence alongside the BOM.

### Surviving a terminal disconnect

For an unattended C run, use this **instead of** the foreground soak command. Start with a fresh seeded and checked installation. Start the database sampler independently using the same exported project environment. Keep the output directory private. Check that the selected client has no existing run before starting. Never repeat the launch if the transport loses its acknowledgement.

```bash
test -f "$trial/owned"
test "$PROFILE" = C
"$engine" exec "$Q-client-1" sh -ec 'test ! -e /tmp/soak.mjs'
nohup bash sample-db.sh >"$trial/db.csv" 2>"$trial/sampler.log" </dev/null &
"$engine" exec -i "$Q-client-1" sh -ec 'cat >/tmp/soak.mjs' <soak.mjs
"$engine" exec -d "$Q-client-1" sh -c 'export DATABASE_URL="postgres://cms:$(cat /keys/db)@db/cms"; node --input-type=module </tmp/soak.mjs >/tmp/loadlog 2>&1; echo $? >/tmp/finished'
```

The driver and runtime samples survive terminal exit in the running containers. They do not survive loss of tmpfs. The sampler needs the host and engine connection to stay available. On reconnect restore the same exports, enter the copied context and source trial.sh. Copy logs before stopping any service. Inspect the exit status and recovery event before treating a run as complete.

```bash
"$engine" exec "$Q-client-1" cat /tmp/loadlog >"$trial/loadlog"
for service in cms peer worker worker2; do
  "$engine" inspect "$Q-$service-1" --format '{{.State.StartedAt}}' >"$trial/$service.start"
  "$engine" exec "$Q-$service-1" cat /tmp/process.csv >"$trial/$service.csv"
done
test "$("$engine" exec "$Q-client-1" cat /tmp/finished)" = 0
```

Keep a failed or partial run. Compare each window's successes and error classes, persisted revisions, orders, accepted deliveries and workflow results. Account for seed data and scheduled ticks separately. After collecting idle samples stop ingress, listeners and workers, verify zero exits and check for remaining database clients as in the paired backup procedure.
