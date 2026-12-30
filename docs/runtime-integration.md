# Runtime infrastructure verification

[EPIC-04](https://github.com/klnap/aonida/issues/424) covers queue wakeups, request execution, cache isolation, storage routing and delegated work. The [integrated revision](https://github.com/klnap/aonida/commit/b06508ce1ad2fc028dddbf402bbdc9985f461f15) passed [Quality gates on main](https://github.com/klnap/aonida/actions/runs/52642242482), including the PostgreSQL shards, integration suite, package consumers and audit.

## Evidence by boundary

| Issue | Exercise | Observed result |
| --- | --- | --- |
| #166 | [BullMQ adapters](../packages/providers/jobs/bullmq/test/jobs-postgres.integration.test.ts) | Removing the Redis scheduler and reconnecting recovered committed work without another enqueue. Rolled-back work produced no receipt. Closing a PostgreSQL-backed runner recorded an interrupted attempt with `SHUTDOWN`. |
| #167 | [Job lifecycle](../tests/integration/jobs.integration.test.ts) | Competing runners claimed due work once. Expired workers could not commit stale results. A restarted chain retried its failed step and committed one notification. |
| #168 | [Request host](../tests/integration/request-host.integration.test.ts) | Concurrent callers shared startup and recovered after a failed boot. Warm requests retained separate identities. Closing drained admitted requests and left queued work for a separate worker. |
| #169 | [Content cache](../packages/aonida/postgres-test/content-cache.test.ts) | Independent instances separated grants, locales and publication stages. Rollback restored the version vector. Readers after commit could not reuse an older in-flight read. |
| #170 | [Media lifecycle](../packages/aonida/postgres-test/media-lifecycle.test.mjs) and [storage identities](../tests/integration/storage-identities.integration.test.ts) | Private and ambiguous upload destinations were refused. Changing the default did not redirect existing reads to an unrelated object with the same key. |
| #408 | [Upgrade and retry](../tests/integration/jobs.integration.test.ts) | An absent handler consumed no attempts. An explicit conversion preserved legacy amounts. An unsupported version failed before execution. After handler restoration only one of two competing retries succeeded. |
| #409 | [Delegated retries](../packages/aonida/postgres-test/job-management-integrity.test.mjs), [import checkpoints](../packages/aonida/postgres-test/background-transfer.test.mjs) and [exports](../packages/aonida/postgres-test/transfer-query.test.mjs) | An operator retry rechecked the original actor. Revocation stopped subsequent writes and stale downloads without preventing system cleanup. Restoring access permitted a new export without replay. |
| #410 | [Warm public readers](../tests/integration/public-cache-policy.integration.test.ts) | After visibility restrictions, cached reads matched uncached denials and a permitted control still hit. Provider outage fell back to the authoritative read. |

## Reproduction and limits

Use the [verification matrix](quality-gates.md) with a frozen install and fresh package output. Use only a disposable PostgreSQL 18 cluster and isolated Redis. Set `AONIDA_TEST_POSTGRES_ADMIN_URL`, `AONIDA_JOBS_REDIS_URL` and `AONIDA_CACHE_REDIS_URL` to loopback test endpoints. Without the Redis URL the optional wakeup test is skipped.

Run `bun run --filter @aonida/jobs-bullmq test` and the linked integration files with `bunx vp test --maxWorkers=1`. The provider run exercised all three tests locally with Redis and PostgreSQL. GitHub Actions also exercised the standard service matrix. These checks cover isolated workers and simulated interruptions. They do not establish production throughput, guarantee exactly-once external delivery or revoke copies already downloaded.
