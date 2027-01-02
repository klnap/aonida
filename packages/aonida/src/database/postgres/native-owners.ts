import { moveTable, moveHistory, moveProviders, nativeHistory } from './shared-storage.js'
import { receiptSchema } from './receipts.js'
import { workflowSchemaStatements } from '../../../../modules/workflows/postgres/schema.js'
import { Migration, type Migrator } from '@mikro-orm/migrations'
import type { EntityManager } from '@mikro-orm/postgresql'
import type { MigrationStatus } from 'aonida/database'
import { databaseOf, sql, type Database } from './orm/index.js'
import { compareHistory, OwnerMigrationError } from './owner-migrations.js'
import { hierarchySchemaStatements } from '../../../../modules/taxonomy/postgres/hierarchy-schema.js'
import { orderableSchemaStatements } from '../../../../modules/ordering/postgres/orderable-schema.js'
import { notificationDeliverySchemaStatements } from './notification-delivery-schema.js'
import { campaignSchema, campaignTables } from './campaign-schema.js'

// The last shared baseline. Earlier journal prefixes are still replayable in isolation.
export const nativeBaseline = 'Migration20261212060000_managed_media'
interface NativeOwner {
  id: string
  schema: string
  tables: Record<string, string>
}

// Frozen adoption contract. Column lists verify legacy identities before moving any relation.
const owners: NativeOwner[] = [
  { id: 'operations', schema: 'aonida_operations', tables: { operation_receipts: 'id payload expires_at' } },
  { id: 'auth', schema: 'auth', tables: {
    cms_administrators: 'user_id origin granted_at',
    cms_users: 'user_id first_name last_name status profile version created_at updated_at',
    cms_invitations: 'id email role_ids token_digest status expires_at created_at created_by accepted_at accepted_user_id revoked_at team_ids',
    cms_roles: 'id name description permissions version created_at updated_at created_by updated_by',
    cms_user_roles: 'user_id role_id granted_by granted_at',
    cms_teams: 'id name description version created_at updated_at authorization_version',
    cms_team_members: 'team_id user_id created_at',
    cms_team_roles: 'team_id role_id assigned_by assigned_at',
  } },
  { id: 'localization', schema: 'aonida_localization', tables: {
    cms_content_locales: 'code label direction flag',
    cms_model_locale_policies: 'model locale',
    cms_project_settings: 'id project_name default_locale initialized_at default_scheduling_time_zone',
  } },
  { id: 'content', schema: 'aonida_content', tables: {
    operation_logs: 'id operation_id correlation_id action actor_type actor_id source resource_type resource_model resource_id locale scope version_before version_after changed_fields changes revision_references created_at',
    content_trash: 'model document_id trashed_at actor_id',
    content_reference_index: 'source_model source_id target_model target_id path kind weak stage scope locale media_kind trashed',
    content_reference_index_state: 'model fingerprint indexed_at',
    query_playground_installation: 'singleton id',
    query_playground_library: 'actor library',
  } },
  { id: 'comments', schema: 'aonida_comments', tables: {
    editorial_comment_threads: 'id model document_id anchor_key anchor created_at resolved_at resolved_by version',
    editorial_comments: 'id thread_id is_root author content created_at edited_at version reply_to_comment_id',
    cms_editor_presence: 'model document_id actor_id session_id client_id actor locale field_path activity updated_at expires_at',
  } },
  { id: 'notifications', schema: 'aonida_notifications', tables: {
    cms_notifications: 'id recipient_id type category data actor_id resource group_key idempotency_key created_at read_at',
    cms_notification_preferences: 'recipient_id category channel enabled',
  } },
  { id: 'publication', schema: 'aonida_publication', tables: {
    cms_content_release: 'id name description status entries scheduled_at time_zone execution_id history created_by failure_code failure_message result created_at updated_at version',
    cms_publication_schedule: 'id model document_id locales action starts_at ends_at time_zone expected_version include_shared content_hash published_hash impact_tokens end_impact_tokens status created_by start_execution_id end_execution_id last_execution_id last_phase failure_code failure_message result created_at updated_at version generation',
  } },
  { id: 'jobs', schema: 'aonida_jobs', tables: {
    cms_job_execution: 'id job_name input status scheduled_at started_at completed_at attempts attempts_in_budget max_attempts progress result error_code error_message lease_owner lease_until cancel_requested idempotency_key actor_type actor_id schedule_id scheduled_tick created_at updated_at group_id group_kind group_step',
    cms_job_attempt: 'execution_id attempt started_at finished_at status error_code error_message',
    cms_job_group: 'id kind status total queued running succeeded failed cancelled completed_steps current_step created_at completed_at',
    cms_job_schedule: 'id job_name input every_ms time_zone overlap max_attempts active next_run_at last_run_at created_at updated_at cron_expression',
    cms_job_worker: 'id started_at heartbeat_at expires_at',
  } },
  { id: 'transfer', schema: 'aonida_transfer', tables: {
    cms_transfer_artifact: 'id job_id owner_id storage_id storage_key purpose filename content_type size expires_at',
  } },
  { id: 'outbox', schema: 'aonida_outbox', tables: {
    content_outbox_event: 'id event created_at',
    content_outbox_delivery: 'event_id target status attempts available_at lease_token lease_until last_outcome finished_at last_error_code last_http_status',
  } },
  { id: 'media', schema: 'aonida_media', tables: {
    media: 'model id storage state kind created_at file object_key upload_intent',
    media_index_state: 'id schema',
    media_reference: 'asset_model asset_id owner_model owner_id scope record_id locale path field position usage',
    media_renditions: 'model asset_id rendition_id storage object_key state kind recipe created_at file',
  } },
  { id: 'ordering', schema: 'aonida_ordering', tables: {
    cms_ordering_rankings: 'model source context_id mode enabled version updated_at',
    cms_ordering_positions: 'model source context_id locale document_id rank',
    cms_ordering_scope_versions: 'model source context_id locale version',
    cms_ordering_sources: 'model source context_model field_path direction enabled',
  } },
  { id: 'workflows', schema: 'aonida_workflows', tables: {
    workflow_run: 'id name principal request_key fingerprint status delivery body updated_at',
    workflow_signal: 'token event_id payload run_id occurrence closed updated_at',
  } },
  { id: 'hierarchy', schema: 'aonida_hierarchy', tables: {
    cms_hierarchy_nodes: 'model locale stage document_id parent_id mpath sibling_rank icon',
    cms_hierarchy_settings: 'model mode version updated_at',
  } },
]
const authTables = ['account','apikey','jwks','layout_preference','mcp_grant','oauthAccessToken','oauthClient',
  'oauthClientAssertion','oauthClientResource','oauthConsent','oauthRefreshToken','oauthResource','rate_limit','session','user','verification']
const namespaces = owners.map(owner => owner.schema)
const names = owners.flatMap(owner => Object.keys(owner.tables))

// Only this built-in transition can take possession of the enumerated public tables.
// Consumer migrations always use the guarded owner loader.
export const nativeOwnerIds = owners.map(owner => owner.id)

export const nativeMigrations: { name: string; class: new (...args: ConstructorParameters<typeof Migration>) => Migration }[] = owners.map(({ id, schema, tables }) => ({
  name: 'Native0001_' + id,
  class: class extends Migration {
    override async up() {
      const create = id === 'operations' ? receiptSchema : id === 'workflows' ? workflowSchemaStatements : id === 'ordering' ? orderableSchemaStatements : id === 'hierarchy' ? hierarchySchemaStatements : undefined
      if (create && !(await this.execute(`SELECT to_regclass('public.${Object.keys(tables)[0]}') AS source`))[0]?.source) {
        this.addSql(`SET LOCAL search_path TO "${schema}", public`)
        for (const statement of create) this.addSql(statement)
        this.addSql('SET LOCAL search_path TO public')
      } else {
        for (const table of Object.keys(tables)) this.addSql(`ALTER TABLE public."${table}" SET SCHEMA "${schema}"`)
      }
      if (id === 'media') {
        // Views follow relation OIDs. SQL/PLpgSQL bodies are text, including those of
        // disabled owners. Rebind only functions attached to our generated projections.
        this.addSql(`DO $rebind$
        DECLARE definition text;
        BEGIN
          FOR definition IN
            SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE (n.nspname='public' OR n.nspname ~ '^aonida_owner_[a-f0-9]{48}$')
              AND p.prokind='f' AND NOT p.prosecdef AND p.prosrc LIKE '%public.media_reference%'
              AND (EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
                WHERE t.tgfoid=p.oid AND t.tgname IN ('write_record','insert_link','unlink_record')
                  AND c.relnamespace=p.pronamespace AND (obj_description(c.oid,'pg_class') LIKE 'model-pair:%'
                    OR t.tgname='unlink_record' AND (
                      EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite r ON r.oid=d.objid
                        WHERE d.classid='pg_rewrite'::regclass AND d.refclassid='pg_class'::regclass
                          AND d.refobjid=c.oid AND obj_description(r.ev_class,'pg_class') LIKE 'model-pair:%')
                      OR EXISTS (SELECT 1 FROM pg_trigger link JOIN pg_proc writer ON writer.oid=link.tgfoid
                        WHERE link.tgname='insert_link' AND writer.pronamespace=c.relnamespace
                          AND obj_description(link.tgrelid,'pg_class') LIKE 'model-pair:%'
                          AND strpos(writer.prosrc, 'FROM "' || n.nspname || '"."' || c.relname || '" s ') > 0))))
                OR EXISTS (SELECT 1 FROM pg_depend d JOIN pg_rewrite r ON r.oid=d.objid
                  WHERE d.classid='pg_rewrite'::regclass AND d.refclassid='pg_proc'::regclass AND d.refobjid=p.oid
                    AND obj_description(r.ev_class,'pg_class') LIKE 'model-pair:%'))
          LOOP
            EXECUTE replace(definition,'public.media_reference','aonida_media.media_reference');
          END LOOP;
        END $rebind$`)
      }
    }
  },
}))

const editMigration = 'Native0002_content'
nativeMigrations.push({
  name: editMigration,
  class: class extends Migration {
    override async up() {
      this.addSql(`CREATE TABLE aonida_content.edit_evidence (
        model text NOT NULL, document_id text NOT NULL, base_version integer NOT NULL,
        version integer NOT NULL, paths jsonb NOT NULL,
        PRIMARY KEY (model, document_id), CHECK (base_version < version AND jsonb_typeof(paths) = 'object')
      )`)
    }
  },
})

const leaseMigration = 'Native0003_content'
nativeMigrations.push({
  name: leaseMigration,
  class: class extends Migration {
    override async up() {
      this.addSql(`CREATE TABLE aonida_content.field_leases (
        model text NOT NULL, document_id text NOT NULL, path text NOT NULL,
        user_id text NOT NULL, session_id text NOT NULL, client_id uuid NOT NULL,
        fence uuid NOT NULL DEFAULT gen_random_uuid(), expires_at timestamptz NOT NULL,
        PRIMARY KEY (model, document_id, path)
      )`)
    }
  },
})

const avatarMigration = 'Native0002_auth'
nativeMigrations.push({
  name: avatarMigration,
  class: class extends Migration {
    override async up() {
      this.addSql('ALTER TABLE auth.cms_users ADD COLUMN avatar jsonb')
    }
  },
})

const tagMigration = 'Native0004_content'
nativeMigrations.push({
  name: tagMigration,
  class: class extends Migration {
    override async up() {
      this.addSql(`CREATE TABLE aonida_content.tags (
        id text PRIMARY KEY, parent_id text REFERENCES aonida_content.tags(id) ON DELETE CASCADE,
        name text COLLATE "C" NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
        color text NOT NULL CHECK (color ~ '^#[0-9a-f]{6}$'),
        description text CHECK (char_length(description) <= 1000),
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT tag_siblings UNIQUE NULLS NOT DISTINCT (parent_id,name) DEFERRABLE INITIALLY IMMEDIATE,
        CHECK (id <> parent_id)
      )`)
      this.addSql(`CREATE TABLE aonida_content.tag_assignments (
        model text NOT NULL, document_id text NOT NULL,
        tag_id text NOT NULL REFERENCES aonida_content.tags(id) ON DELETE CASCADE,
        PRIMARY KEY(model, document_id, tag_id)
      )`)
      this.addSql('CREATE INDEX tag_resources ON aonida_content.tag_assignments(tag_id, model, document_id)')
    }
  },
})

const receiptMigration = 'Native0005_content'
function receiptStatements(shared: boolean) {
  const prefix = shared ? 'public.aonida_' : 'aonida_content.'
  return [
    `ALTER TABLE ${prefix}tag_assignments ADD COLUMN instance_id uuid NOT NULL DEFAULT gen_random_uuid()`,
    `ALTER TABLE ${prefix}tags ADD COLUMN merge_version bigint NOT NULL DEFAULT 0`,
    `CREATE TABLE ${prefix}tag_operations (
      receipt uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      app text NOT NULL DEFAULT current_database(), actor text NOT NULL, request_id text NOT NULL,
      payload jsonb NOT NULL, result jsonb NOT NULL, instances jsonb NOT NULL, merge_version bigint NOT NULL,
      expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
      purge_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '15 minutes',
      undone_at timestamptz, UNIQUE (app, actor, request_id)
    )`,
    `CREATE INDEX tag_operations_expiry ON ${prefix}tag_operations(purge_at)`,
  ]
}
nativeMigrations.push({
  name: receiptMigration,
  class: class extends Migration {
    async up() {
      for (const statement of receiptStatements(false)) this.addSql(statement)
    }
  },
})

const taskMigration = 'Native0006_content'
function taskStatements(schema: 'aonida_content' | 'public') {
  return [
    `CREATE TABLE ${schema}.editorial_tasks (
      id uuid PRIMARY KEY,
      title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
      description text,
      created_by text NOT NULL,
      assignee_id text NOT NULL,
      priority smallint NOT NULL CHECK (priority BETWEEN 1 AND 5),
      due_at timestamptz,
      time_zone text,
      status text NOT NULL CHECK (status IN ('open','in-progress','done','cancelled')),
      target jsonb NOT NULL CHECK (jsonb_typeof(target) = 'object'),
      version integer NOT NULL CHECK (version > 0),
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL,
      CHECK ((due_at IS NULL) = (time_zone IS NULL))
    )`,
    `CREATE INDEX editorial_tasks_assignee_status_updated ON ${schema}.editorial_tasks (assignee_id,status,updated_at DESC,id DESC)`,
    `CREATE INDEX editorial_tasks_target ON ${schema}.editorial_tasks ((target->>'model'),(target->>'documentId'))`,
    `CREATE TABLE ${schema}.editorial_task_history (
      task_id uuid NOT NULL REFERENCES ${schema}.editorial_tasks(id) ON DELETE CASCADE,
      version integer NOT NULL CHECK (version > 0),
      action text NOT NULL CHECK (action IN ('create','edit','assign','reassign','start','complete','reopen','cancel')),
      actor_id text NOT NULL,
      changed_at timestamptz NOT NULL,
      snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
      PRIMARY KEY (task_id,version)
    )`,
  ]
}
nativeMigrations.push({
  name: taskMigration,
  class: class extends Migration {
    override up() { for (const statement of taskStatements('aonida_content')) this.addSql(statement) }
  },
})

const routingMigration = 'Native0002_locale_routing'
const routingColumns = 'ADD COLUMN language_group text NULL, ADD COLUMN fallback_locale text NULL'
nativeMigrations.push({
  name: routingMigration,
  class: class extends Migration {
    override up() { this.addSql('ALTER TABLE aonida_localization.cms_content_locales ' + routingColumns) }
  },
})

const jobsMigration = 'Native0002_jobs'
const jobColumns = 'ADD COLUMN priority smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 10), ADD COLUMN blocked_by_failure uuid'
nativeMigrations.push({
  name: jobsMigration,
  class: class extends Migration {
    override up() { this.addSql('ALTER TABLE aonida_jobs.cms_job_execution ' + jobColumns) }
  },
})

const campaignMigration = 'Native0002_publication'
nativeMigrations.push({
  name: campaignMigration,
  class: class extends Migration {
    override up(): void {
      for (const statement of campaignSchema('aonida_publication')) this.addSql(statement)
    }
  },
})

const campaignExecutionMigration = 'Native0003_publication'
const campaignExecutionSchema = (schema: 'public' | 'aonida_publication') =>
  `ALTER TABLE ${schema}.cms_content_release DROP CONSTRAINT campaign_draft,
    ADD CONSTRAINT campaign_sources CHECK (campaign_count = 0 OR entries = '[]'::jsonb)`
nativeMigrations.push({
  name: campaignExecutionMigration,
  class: class extends Migration {
    override up(): void { this.addSql(campaignExecutionSchema('aonida_publication')) }
  },
})

const notificationDeliveryMigration = 'Native0002_notifications'
nativeMigrations.push({
  name: notificationDeliveryMigration,
  class: class extends Migration {
    override up() {
      for (const statement of notificationDeliverySchemaStatements('aonida_notifications')) this.addSql(statement)
    }
  },
})

const sourceMigration = 'Native0002_media'
const sourceTable = (schema: 'aonida_media' | 'public') => `CREATE TABLE ${schema}.media_source_versions (
  model text NOT NULL, asset_id text NOT NULL, source_version text NOT NULL,
  storage text NOT NULL, object_key text NOT NULL, retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (model, asset_id, source_version)
)`
nativeMigrations.push({
  name: sourceMigration,
  class: class extends Migration {
    override up() { this.addSql(sourceTable('aonida_media')) }
  },
})

const archiveMigration = 'Native0003_media'
const archiveStatements = (schema: 'public' | 'aonida_media') => [
  `ALTER TABLE ${schema}.media ADD COLUMN archived boolean NOT NULL DEFAULT false`,
  `ALTER TABLE ${schema}.media_reference ADD COLUMN source_version text`,
]
nativeMigrations.push({
  name: archiveMigration,
  class: class extends Migration {
    override up() { for (const statement of archiveStatements('aonida_media')) this.addSql(statement) }
  },
})

function historyFor(id: string) {
  if (id === 'media') return ['Native0001_media', sourceMigration, archiveMigration]
  if (id === 'notifications') return ['Native0001_notifications', notificationDeliveryMigration]
  if (id === 'publication') return ['Native0001_publication', campaignMigration, campaignExecutionMigration]
  if (id === 'jobs') return ['Native0001_jobs', jobsMigration]
  if (id === 'localization') return ['Native0001_localization', routingMigration]
  if (id === 'auth') return ['Native0001_auth', avatarMigration]
  return ['Native0001_' + id, ...(id === 'content' ? [editMigration, leaseMigration, tagMigration, receiptMigration, taskMigration] : [])]
}

const extras = ['edit_evidence', 'field_leases', 'tags', 'tag_assignments', 'tag_operations', 'editorial_tasks', 'editorial_task_history']
const sharedName = (name: string) => ['tags', 'tag_assignments', 'tag_operations'].includes(name) ? 'aonida_' + name : name
function inventory(owner: NativeOwner) {
  return [...Object.keys(owner.tables), ...(owner.id === 'publication' ? campaignTables : owner.id === 'media' ? ['media_source_versions'] : owner.id === 'content' ? extras : owner.id === 'auth' ? authTables : [])]
}

export async function sharedStorage(db: Database) {
  return Boolean((await db.execute(sql`SELECT to_regclass('public.mikro_orm_migrations_native_auth') AS marker`))[0]?.marker)
}

export async function consolidate(db: Database, ids: string[], providers: boolean) {
  for (const owner of owners.filter(item => ids.includes(item.id))) {
    for (const table of inventory(owner)) await moveTable(db, owner.schema, table, sharedName(table))
    if (owner.id === 'notifications') {
      const [delivery] = await db.execute(sql`SELECT to_regclass(${owner.schema + '.cms_notification_deliveries'}) AS delivery_table`)
      if (delivery?.delivery_table) await moveTable(db, owner.schema, 'cms_notification_deliveries')
    }
    await moveHistory(db, owner.schema, nativeHistory(owner.id))
  }
  if (providers) await moveProviders(db)
}

export async function nativeStatuses(db: Database, hierarchy: boolean, upgrading = false) {
  const shared = await sharedStorage(db)
  const historiesByName = new Map(owners.map(owner => [nativeHistory(owner.id), owner.schema]))
  const mapping = new Map(owners.flatMap(owner => inventory(owner).map(name => [sharedName(name), { schema: owner.schema, name }] as const)))

  const rows = await db.execute(sql`SELECT n.nspname, c.relname, c.relkind,
    ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
    EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_class target ON target.oid=k.confrelid
      JOIN pg_class source ON source.oid=k.conrelid WHERE k.contype='f' AND c.oid IN (k.conrelid,k.confrelid)
      AND source.relnamespace<>target.relnamespace) AS foreign_edge
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE (n.nspname IN (${sql.join(['public', ...namespaces])}) OR n.nspname ~ '^aonida_owner_[a-f0-9]{48}$')
      AND c.relkind IN ('r','p','v','m','f') AND (c.relname IN (${sql.join([...mapping.keys(),...historiesByName.keys(),...names,'edit_evidence','field_leases','cms_notification_deliveries','mikro_orm_migrations'])})
        OR n.nspname='aonida_content' AND c.relname IN ('tags','tag_assignments','tag_operations')
        OR n.nspname='auth' AND c.relname IN (${sql.join(authTables)}))`)
  if (shared) {
    const foreign = await db.execute(sql`SELECT s.relname AS source, t.relname AS target
      FROM pg_constraint k JOIN pg_class s ON s.oid=k.conrelid JOIN pg_class t ON t.oid=k.confrelid
      WHERE k.contype='f' AND s.relnamespace='public'::regnamespace AND t.relnamespace=s.relnamespace`)
    const crossing = new Set(foreign.filter(edge => mapping.get(edge.source)?.schema !== mapping.get(edge.target)?.schema)
      .flatMap(edge => [edge.source, edge.target]))
    for (const row of rows) {
      if (crossing.has(row.relname)) row.foreign_edge = true
      const match = mapping.get(row.relname)
      const history = historiesByName.get(row.relname)
      if (row.nspname !== 'public' && (match || row.relname === 'mikro_orm_migrations' && namespaces.includes(row.nspname)))
        row.nspname = 'conflict'
      else if (row.nspname === 'public' && match) {
        row.nspname = match.schema
        row.relname = match.name
      } else if (row.nspname === 'public' && history) {
        row.nspname = history
        row.relname = 'mikro_orm_migrations'
      }
    }
  }
  const reads = namespaces.filter(schema => rows.some(r => r.nspname === schema && r.relname === 'mikro_orm_migrations' && r.relkind === 'r'))
    .map(schema => sql`SELECT ${schema}::text AS schema, ARRAY(SELECT name::text FROM ${shared ? sql.identifier('public', nativeHistory(owners.find(o => o.schema === schema)!.id)) : sql.identifier(schema,'mikro_orm_migrations')} ORDER BY id) AS names`)
  const histories = reads.length ? await db.execute(sql.join(reads, sql` UNION ALL `)) : []
  const result: (MigrationStatus & { owner: string; schema: string })[] = []
  for (const { id, schema, tables } of owners) {
    const installed = rows.filter(r => Object.hasOwn(tables, r.relname))
    const history = histories.find(r => r.schema === schema)
    if (id === 'hierarchy' && !hierarchy && !installed.length && !history) continue
    const status = compareHistory(historyFor(id), history?.names ?? [])
    const expected = status.applied ? schema : 'public'
    const missing = installed.length !== Object.keys(tables).length
    const canCreate = !status.applied && !installed.length && (id === 'operations' || id === 'hierarchy' || id === 'ordering' || id === 'workflows')
    const invalidTable = (table: string, migration: number, columns: string[]) => {
      const matches = rows.filter(r => r.relname === table)
      return (status.applied ?? 0) >= migration
        ? matches.length !== 1 || matches.some(r => r.nspname !== schema || r.relkind !== 'r' || r.foreign_edge ||
          columns.some(column => !r.columns.includes(column)))
        : matches.length !== 0
    }
    const invalidCampaign = id === 'publication' && (
      invalidTable('cms_release_member', 2, ['id', 'release_id', 'model', 'document_id', 'scope', 'locale', 'version', 'discarded']) ||
      invalidTable('cms_release_checkpoint', 2, ['member_id', 'version', 'author', 'snapshot', 'created_at']) ||
      installed.some(r => r.relname === 'cms_content_release' && r.columns.includes('campaign_count') !== ((status.applied ?? 0) >= 2)))
    const invalidEvidence = id === 'content' && (
      invalidTable('tags', 4, ['id', 'parent_id', 'name', 'color', 'description', 'created_at', 'updated_at']) ||
      invalidTable('tag_assignments', 4, ['model', 'document_id', 'tag_id']) ||
      rows.some(r => (r.relname === 'tag_assignments' && r.columns.includes('instance_id') !== ((status.applied ?? 0) >= 5)) ||
        (r.relname === 'tags' && r.columns.includes('merge_version') !== ((status.applied ?? 0) >= 5))) ||
      invalidTable('tag_operations', 5, ['receipt','app','actor','request_id','payload','result','instances','merge_version','expires_at','purge_at','undone_at']) ||
      invalidTable('editorial_tasks', 6, ['id','title','created_by','assignee_id','priority','due_at','time_zone','status','target','version','created_at','updated_at']) ||
      invalidTable('editorial_task_history', 6, ['task_id','version','action','actor_id','changed_at','snapshot']) ||
      invalidTable('edit_evidence', 2, ['model', 'document_id', 'base_version', 'version', 'paths']) ||
      invalidTable('field_leases', 3, ['model', 'document_id', 'path', 'user_id', 'session_id', 'client_id', 'fence', 'expires_at']))
    const invalidAvatar = id === 'auth' && installed.some(r => r.relname === 'cms_users' &&
      r.columns.includes('avatar') !== ((status.applied ?? 0) >= 2))
    const invalidRouting = id === 'localization' && installed.some(r => r.relname === 'cms_content_locales' &&
      ['language_group', 'fallback_locale'].some(column => r.columns.includes(column) !== ((status.applied ?? 0) >= 2)))
    const invalidJobs = id === 'jobs' && installed.some(r => r.relname === 'cms_job_execution' &&
      ['priority', 'blocked_by_failure'].some(column => r.columns.includes(column) !== ((status.applied ?? 0) >= 2)))
    const deliveryRows = id === 'notifications' ? rows.filter(r => r.relname === 'cms_notification_deliveries') : []
    const invalidNotificationDeliveries = id === 'notifications' && ((status.applied ?? 0) >= 2
      ? deliveryRows.length !== 1 || deliveryRows.some(r => r.nspname !== (shared ? 'public' : schema) || r.relkind !== 'r' || r.foreign_edge ||
        ['delivery_id', 'channel', 'attempt_id', 'state', 'attempts', 'updated_at'].some(column => !r.columns.includes(column)))
      : deliveryRows.length !== 0)
    const invalidSources = id === 'media' && (
      installed.some(r => r.relname === 'media_reference' && r.columns.includes('source_version') !== ((status.applied ?? 0) >= 3)) ||
      installed.some(r => r.relname === 'media' && r.columns.includes('archived') !== ((status.applied ?? 0) >= 3)) ||
      invalidTable('media_source_versions', 2,
      ['model', 'asset_id', 'source_version', 'storage', 'object_key', 'retired_at']))
    const conflict = invalidSources || invalidJobs || invalidRouting || invalidNotificationDeliveries || (shared && !status.applied && !canCreate) || invalidAvatar || invalidEvidence || (id === 'workflows' || id === 'operations') && !status.applied && installed.length > 0 || missing && !canCreate || installed.some(r => r.nspname !== expected || r.relkind !== 'r' ||
      tables[r.relname]!.split(' ').some(column => !r.columns.includes(column)) || status.applied && r.foreign_edge)
      || id === 'auth' && authTables.some(name => !rows.some(r => r.nspname === 'auth' && r.relname === name &&
        r.relkind === 'r' && (!status.applied || !r.foreign_edge)))
    result.push({ owner: 'native:' + id, schema: shared && status.applied ? 'public' : schema, ...status,
      ...(!shared && !upgrading && { state: 'pending' as const }), ...((conflict || invalidCampaign) && { state: 'incompatible' as const }) })
  }
  return result
}

export async function migrateNative(em: EntityManager, migrator: Migrator, hierarchy: boolean) {
  const db = databaseOf(em)
  const shared = await sharedStorage(db)
  const before = await nativeStatuses(db, hierarchy, true)
  const conflict = before.find(entry => entry.state === 'incompatible')
  if (conflict) throw new OwnerMigrationError('Conflicting storage or history for ' + conflict.owner)
  const owners = []
  const newSchemas: string[] = []
  for (const { owner, schema, state, applied: count } of before) {
    if (state !== 'pending') continue
    const migrations = historyFor(owner.slice('native:'.length)).slice(count)
    // After consolidation the original namespace no longer exists. Apply this exact
    // successor and append its receipt to the relocated owner ledger in the same transaction.
    if (shared && owner === 'native:media' && count !== undefined && count >= 1) {
      for (const migration of migrations) {
        if (migration === sourceMigration) await db.execute(sql.raw(sourceTable('public')))
        else if (migration === archiveMigration) {
          for (const statement of archiveStatements('public')) await db.execute(sql.raw(statement))
        }
        else throw new OwnerMigrationError('Unsupported consolidated media migration')
        await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('media'))} (name) VALUES (${migration})`)
      }
      owners.push({ owner, schema, applied: migrations })
      continue
    }
    if (shared && owner === 'native:jobs' && count === 1 && migrations.length === 1 && migrations[0] === jobsMigration) {
      await db.execute(sql.raw('ALTER TABLE public.cms_job_execution ' + jobColumns))
      await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('jobs'))} (name) VALUES (${jobsMigration})`)
      owners.push({ owner, schema, applied: [jobsMigration] })
      continue
    }
    if (shared && owner === 'native:localization' && count === 1 && migrations.length === 1 && migrations[0] === routingMigration) {
      await db.execute(sql.raw('ALTER TABLE public.cms_content_locales ' + routingColumns))
      await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('localization'))} (name) VALUES (${routingMigration})`)
      owners.push({ owner, schema, applied: [routingMigration] })
      continue
    }
    if (shared && owner === 'native:publication' && (count === 1 || count === 2)) {
      for (const migration of migrations) {
        if (migration === campaignMigration) {
          for (const statement of campaignSchema('public')) await db.execute(sql.raw(statement))
        } else if (migration === campaignExecutionMigration) await db.execute(sql.raw(campaignExecutionSchema('public')))
        else throw new OwnerMigrationError('Unsupported publication migration.')
        await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('publication'))} (name) VALUES (${migration})`)
      }
      owners.push({ owner, schema, applied: migrations })
      continue
    }
    if (shared && owner === 'native:notifications' && count === 1 && migrations.length === 1 && migrations[0] === notificationDeliveryMigration) {
      for (const statement of notificationDeliverySchemaStatements('public')) await db.execute(sql.raw(statement))
      await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('notifications'))} (name) VALUES (${notificationDeliveryMigration})`)
      owners.push({ owner, schema, applied: [notificationDeliveryMigration] })
      continue
    }
    if (shared && owner === 'native:content' && count === 4 && migrations.length === 2 &&
      migrations[0] === receiptMigration && migrations[1] === taskMigration) {
      for (const statement of receiptStatements(true)) await db.execute(sql.raw(statement))
      for (const statement of taskStatements('public')) await db.execute(sql.raw(statement))
      await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('content'))} (name)
        VALUES (${receiptMigration}), (${taskMigration})`)
      owners.push({ owner, schema, applied: [receiptMigration, taskMigration] })
      continue
    }
    if (shared && owner === 'native:content' && count === 5 && migrations.length === 1 && migrations[0] === taskMigration) {
      for (const statement of taskStatements('public')) await db.execute(sql.raw(statement))
      await db.execute(sql`INSERT INTO public.${sql.identifier(nativeHistory('content'))} (name) VALUES (${taskMigration})`)
      owners.push({ owner, schema, applied: [taskMigration] })
      continue
    }
    if (shared && count) throw new OwnerMigrationError('Incomplete shared history for ' + owner)
    newSchemas.push(owner.slice(7))
    const applied = await migrator.up({ schema, migrations, transaction: em.getTransactionContext() })
    owners.push({ owner, schema, applied: applied.map(entry => entry.name) })
  }
  if (shared && newSchemas.length) await consolidate(db, newSchemas, false)
  const problem = (await nativeStatuses(db, hierarchy, true)).find(entry => entry.state !== 'up-to-date')
  if (problem) throw new OwnerMigrationError('Invalid native migration result for ' + problem.owner)
  return owners
}
