import { applyFixtures, type FixtureBatch, type FixtureOutcome } from './fixture-run.js'
import { assertFixtureTarget, type TestDatabase } from './postgres.js'
import type { CreateInput, LocalDocument } from '../../../modules/content/types.js'
import type { App, AppEvent, Operation } from '../application/instance.js'
import type { AppConfig } from '../application/config.js'
import { createAppHost } from '../application/instance.js'
import type { TrustedActor } from '../contracts/actor.js'
import type { NotificationAPI } from '../../../modules/notifications/registry.js'
import type { EmailConfig, EmailAdapter } from '../providers/email/index.js'
import type { StorageAdapter } from '../providers/storage/types.js'
import type { TranslationProvider } from '../../../modules/localization/translation.js'
import { fakeEmail, fakeEvents, fakeNotifications, fakeQueue, fakeStorage, fakeTranslation } from './fakes.js'
import type { FakeEmail, FakeEvents, FakeNotifications, FakeQueue, FakeStorage, FakeTranslation } from './fakes.js'
import type { JobsAPI } from '../../../modules/jobs/jobs.js'
import { loadSeedScenario, type SeedScenarioOptions } from './seed-plan.js'

export { fakeEmail, fakeEvents, fakeNotifications, fakeQueue, fakeStorage, fakeTranslation } from './fakes.js'
export type { SeedScenario, SeedScenarioOptions } from './seed-plan.js'
export type { FixtureBatch, FixtureOutcome } from './fixture-run.js'
export type { FixtureFile, FixtureRecord, FixtureStep } from './fixture-plan.js'
export { factories } from './factories.js'
export type { FactoryContext, FactoryOptions, FactoryRun } from './factories.js'
export { createTestDatabase } from './postgres.js'
export type { CreateTestDatabaseOptions, TestDatabase } from './postgres.js'
export type { Calls, FakeDispatch, FakeEmail, FakeEmailCall, FakeEvents, FakeNotifications, FakeQueue, FakeStorage, FakeStorageCall, FakeTranslation } from './fakes.js'

export interface TestFakes {
  readonly email: FakeEmail
  readonly notify: FakeNotifications
  readonly events: FakeEvents
  readonly queue: FakeQueue
  readonly storage: Readonly<Record<string, FakeStorage>>
  readonly translation: FakeTranslation
}

export interface CreateTestAppOptions {
  /** Explicitly enable fixture writes to this disposable database with provider fakes. */
  readonly fixtures?: TestDatabase
  /** Project root used for ordinary configuration-relative resources. */
  readonly root?: string
  /** Optional project directory containing local named seed scenarios. */
  readonly seedRoot?: string
  /** Explicit provider replacements take precedence over the corresponding fake. */
  readonly providers?: Partial<NonNullable<AppConfig['providers']>>
  /** Override selected lifecycle options while retaining application composition. */
  readonly production?: boolean
  readonly developmentPort?: number
}

export interface TestApp extends App {
  readonly fake: TestFakes
  applyFixtures(request: Request, batch: FixtureBatch): Promise<readonly FixtureOutcome[]>
  applySeedScenario(request: Request, name: string, options?: SeedScenarioOptions): Promise<readonly FixtureOutcome[]>
  createFixture(request: Request, fixture: Pick<CreateInput, 'model' | 'data'>, options?: Pick<CreateInput, 'locale' | 'mode'>): Promise<LocalDocument>
  /** Authenticate the supplied request through the real authentication boundary and execute with its verified Actor. */
  as(request: Request, operationName: string, input: unknown, options?: TestExecutionOptions): Promise<unknown>
  as<Input, Output, Raw = unknown>(request: Request, operation: Operation<Input, Output, Raw, unknown>, input: NoInfer<RequestInput<Input, Raw>>, options?: TestExecutionOptions): Promise<Output>
  /** Alias for close(), suitable for test-framework afterEach hooks. */
  cleanup(): Promise<void>
}

interface TestExecutionOptions {
  readonly locale?: string
  readonly idempotencyKey?: string
}

type RequestInput<Input, Raw> = unknown extends Raw ? Input : Raw

/**
 * Compose the real application with isolated provider-boundary fakes.
 *
 * A PostgreSQL URL and migrated schema are still required: this helper deliberately has no in-memory database mode.
 */
export async function createTestApp(config: AppConfig, options: CreateTestAppOptions = {}): Promise<TestApp> {
  const target = options.fixtures
  const seedRoot = options.seedRoot ?? options.root ?? process.cwd()
  const database = { ...config.database }
  if (target !== undefined) {
    assertFixtureTarget(target, database.url)
    if (options.production || options.providers) throw new Error('Fixture writes require isolated provider fakes and development mode.')
  }
  const email = fakeEmail()
  const notify = fakeNotifications()
  const events = fakeEvents()
  const queue = fakeQueue()
  const translation = fakeTranslation()
  const storageFakes: Record<string, FakeStorage> = {}
  if (!options.providers?.storage) {
    const byAdapter = new Map<StorageAdapter, FakeStorage>()
    for (const [purpose, adapter] of Object.entries(config.providers?.storage ?? {})) {
      const fake = byAdapter.get(adapter) ?? fakeStorage(adapter.id)
      byAdapter.set(adapter, fake)
      storageFakes[purpose] = fake
    }
    storageFakes.default ??= fakeStorage(storageFakes.media ? 'local-default' : 'local')
    storageFakes.media ??= storageFakes.default
  }

  const providerOverrides: NonNullable<AppConfig['providers']> = {
    ...(config.providers?.email ? { email: config.providers.email } : {}),
    ...(config.providers?.storage ? { storage: config.providers.storage } : {}),
    ...(config.providers?.translation ? { translation: config.providers.translation } : {}),
    email: (options.providers?.email ?? email.adapter) as EmailConfig | EmailAdapter,
    storage: options.providers?.storage ?? Object.freeze(Object.fromEntries(
      Object.entries(storageFakes).map(([purpose, fake]) => [purpose, fake.adapter as StorageAdapter]),
    )),
    translation: (options.providers?.translation ?? translation.provider) as TranslationProvider,
    // External upload transports are not safe test defaults. A test must explicitly opt in.
    ...(options.providers?.upload ? { upload: options.providers.upload } : {}),
  }
  const testConfig: AppConfig = { ...config, database, providers: providerOverrides }
  const hooks = {
    queue: queue.api as JobsAPI,
    notify: (real: NotificationAPI) => {
      notify.setTypes(real.types, real.categories)
      return notify.api
    },
    event: <Input>(event: AppEvent<Input>, input: Input) => events.capture(event.name, input),
  }
  // createAppHost is the same composition and lifecycle as createApp; only this non-public entrypoint accepts test hooks.
  const host = await createAppHost(testConfig, {
    ...(options.root ? { root: options.root } : {}),
    production: options.production ?? false,
    ...(options.developmentPort === undefined ? {} : { developmentPort: options.developmentPort }),
    startOutboxWorker: false,
  }, hooks)

  const fake: TestFakes = Object.freeze({ email, notify, events, queue, storage: storageFakes, translation })
  return Object.freeze(Object.assign(Object.create(host.app) as App, {
    fake,
    async applyFixtures(request: Request, batch: FixtureBatch) {
      assertFixtureTarget(target, database.url)
      const result = await host.app.auth.authenticate(request)
      if (result.status !== 'ok') throw new Error('Fixture writes require an authenticated request.')
      return applyFixtures(target, database.url, config.models, host.app.api, result.actor, batch,
        async model => (await host.app.locale.getModelLocalePolicy(model)).effectiveLocales, host.app.media)
    },
    async applySeedScenario(request: Request, name: string, seedOptions: SeedScenarioOptions = {}) {
      assertFixtureTarget(target, database.url)
      const result = await host.app.auth.authenticate(request)
      if (result.status !== 'ok') throw new Error('Fixture writes require an authenticated request.')
      assertFixtureTarget(target, database.url)
      const loaded = await loadSeedScenario(seedRoot, name, seedOptions)
      assertFixtureTarget(target, database.url)
      return applyFixtures(target, database.url, config.models, host.app.api, result.actor,
        { scenario: loaded.scenario, records: loaded.records },
        async model => (await host.app.locale.getModelLocalePolicy(model)).effectiveLocales,
        host.app.media)
    },
    async createFixture(request: Request, fixture: Pick<CreateInput, 'model' | 'data'>, input?: Pick<CreateInput, 'locale' | 'mode'>) {
      assertFixtureTarget(target, database.url)
      const result = await host.app.auth.authenticate(request)
      if (result.status !== 'ok') throw new Error('Fixture writes require an authenticated request.')
      assertFixtureTarget(target, database.url)
      return host.app.api.create({
        model: fixture.model, data: fixture.data,
        ...(input?.locale !== undefined ? { locale: input.locale } : {}),
        ...(input?.mode !== undefined ? { mode: input.mode } : {}),
      }, { actor: result.actor })
    },
    async as<Input, Output>(request: Request, operation: Operation<Input, Output> | string, input: unknown, execution?: TestExecutionOptions): Promise<Output> {
      const result = await host.app.auth.authenticate(request)
      if (result.status !== 'ok') throw new Error(`Test request authentication failed: ${result.status}.`)
      const actor: TrustedActor = result.actor
      return host.app.api.execute(operation as Operation<Input, Output>, input as Input, {
        actor,
        ...(execution?.locale ? { locale: execution.locale } : {}),
        ...(execution?.idempotencyKey !== undefined ? { idempotencyKey: execution.idempotencyKey } : {}),
      }) as Promise<Output>
    },
    cleanup: () => host.app.close(),
  })) as TestApp
}
