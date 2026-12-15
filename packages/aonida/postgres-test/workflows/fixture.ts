import { randomUUID } from 'node:crypto'
import { MikroORM } from '@mikro-orm/postgresql'
import { compileAppSchema, type Actor, type Module } from 'aonida'
import { migrate } from 'aonida/database/postgres'
import { compilePostgresSchema } from '../../dist/packages/aonida/src/database/postgres/schema.js'
import { buildEntitySchemas } from '../../dist/packages/aonida/src/database/postgres/entities.js'
import { withDatabase, playgroundMigrations, type TestSQL } from '../../../../tooling/testing/postgres/support.js'
import { login, models, open, type Config, type Host } from './checkpoint.js'

export function fixture(run: (context: { host: Host; actor: Actor; sql: TestSQL; config: Config; email: string; password: string }) => Promise<void>, extra: Module[] = []) {
  return withDatabase(async (url, sql) => {
    await migrate({ url, folder: playgroundMigrations })
    const schema = compilePostgresSchema(compileAppSchema({ models }))
    const orm = await MikroORM.init({ clientUrl: url, entities: buildEntitySchemas(schema), pool: { min: 0, max: 2 } })
    try { await orm.schema.create() } finally { await orm.close() }
    // Test instrumentation, scoped to this disposable database. A real adapter
    // would execute these writes directly through the transaction's executor.
    await sql.unsafe(`
      CREATE TABLE probe_write (id text PRIMARY KEY, xid xid8 NOT NULL);
      CREATE FUNCTION probe_write_id() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO probe_write VALUES (NEW.id, pg_current_xact_id());
        RETURN NEW;
      END $$;
      CREATE TRIGGER probe_write_id AFTER INSERT ON reservation FOR EACH ROW EXECUTE FUNCTION probe_write_id();
      CREATE TABLE probe_receipt (key text PRIMARY KEY, output jsonb NOT NULL, compensation jsonb,
        wake uuid NOT NULL, xid xid8 NOT NULL DEFAULT pg_current_xact_id());
      CREATE FUNCTION probe_checkpoint() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE fence jsonb := NEW.input->'fence';
      BEGIN
        IF NEW.job_name <> 'probe.resume' THEN RETURN NEW; END IF;
        IF fence IS NOT NULL THEN
          PERFORM 1 FROM aonida_jobs.cms_job_execution WHERE id = (fence->>'job')::uuid
            AND status = 'running' AND NOT cancel_requested AND lease_owner = fence->>'owner'
            AND attempts = (fence->>'attempt')::integer AND lease_until > clock_timestamp() FOR UPDATE;
          IF NOT FOUND THEN RAISE EXCEPTION 'Stale delivery'; END IF;
        END IF;
        INSERT INTO probe_receipt (key, output, compensation, wake) VALUES (NEW.input->>'key', NEW.input->'output', NEW.input->'compensation', NEW.id);
        NEW.input := jsonb_build_object('key', NEW.input->>'key');
        RETURN NEW;
      END $$;
      CREATE TRIGGER probe_checkpoint BEFORE INSERT ON aonida_jobs.cms_job_execution
        FOR EACH ROW EXECUTE FUNCTION probe_checkpoint();`)
    const config = { url, migrations: playgroundMigrations, secret: randomUUID() }
    const host = await open(config, extra)
    try {
      const email = 'owner@example.test', password = randomUUID()
      await host.authentication.provisionSuperAdmin({ name: 'Owner', email, password })
      await run({ host, actor: await login(host, email, password), sql, config, email, password })
    } finally { await host.close() }
  })
}
