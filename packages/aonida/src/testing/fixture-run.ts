import { isDeepStrictEqual } from 'node:util'
import { OperationError } from '../errors.js'
import type { AppAPI } from '../application/instance.js'
import type { TrustedActor } from '../contracts/actor.js'
import type { Model } from '../models/types.js'
import { planFixtures, type FixtureRecord } from './fixture-plan.js'
import { assertFixtureTarget, type TestDatabase } from './postgres.js'

export interface FixtureBatch {
  readonly scenario: string
  readonly records: readonly FixtureRecord[]
}

export type FixtureOutcome =
  | { readonly key: string; readonly status: 'created' | 'unchanged'; readonly id: string }
  | { readonly key: string; readonly status: 'conflict' | 'failed' | 'unresolved' }

interface Saved {
  readonly input: FixtureRecord
  readonly id: string
  readonly version: number | undefined
  readonly updatedAt: string
}

// Disposable targets cannot be reattached by URL. Retain ownership across TestApp
// restarts only for the lifetime of the original live database handle.
interface Journal {
  readonly actorId: string
  readonly actorType: TrustedActor['type']
  readonly saved: Map<string, Saved | 'unresolved'>
}

const journals = new WeakMap<TestDatabase, Map<string, Journal>>()
const running = new WeakSet<Map<string, Saved | 'unresolved'>>()

export async function applyFixtures(
  target: TestDatabase, url: string, models: readonly Model[], api: AppAPI, actor: TrustedActor,
  { scenario, records }: FixtureBatch,
  locales?: (model: string) => Promise<readonly string[]>,
): Promise<readonly FixtureOutcome[]> {
  assertFixtureTarget(target, url)
  if (typeof scenario !== 'string' || !scenario.trim()) throw new TypeError('Expected a fixture scenario name.')
  const steps = planFixtures(new Map(models.map(model => [model.id, model])), records)
  const scenarios = journals.get(target) ?? new Map<string, Journal>()
  journals.set(target, scenarios)
  const journal = scenarios.get(scenario) ?? { actorId: actor.id, actorType: actor.type, saved: new Map<string, Saved | 'unresolved'>() }
  if (journal.actorId !== actor.id || journal.actorType !== actor.type)
    throw new Error('This fixture scenario belongs to a different actor.')
  scenarios.set(scenario, journal)
  const { saved } = journal
  if (running.has(saved)) throw new Error('This fixture scenario is already running.')
  running.add(saved)
  const ids = new Map<string, string>()
  const results: FixtureOutcome[] = []
  try {
    const allowed = new Map<string, readonly string[]>()
    for (const { key, model, locale } of steps) {
      if (locale === undefined) continue
      if (!locales) throw new TypeError('Missing locale policy at ' + key)
      const codes = allowed.get(model) ?? await locales(model)
      allowed.set(model, codes)
      if (!codes.includes(locale)) throw new TypeError('Unavailable fixture locale at ' + key + '.locale')
    }
    for (const step of steps) {
      assertFixtureTarget(target, url)
      const { key, model } = step
      if (step.dependencies.some(dependency => !ids.has(dependency))) {
        results.push({ key, status: 'conflict' })
        continue
      }
      const input = step.resolve(ids)
      const scope = input.locale === undefined ? { model } : { model, locale: input.locale }
      const previous = saved.get(key)
      if (previous === 'unresolved') {
        results.push({ key, status: 'unresolved' })
        continue
      }
      try {
        if (previous) {
          const current = isDeepStrictEqual(input, previous.input)
            ? await api.findById({ ...scope, id: previous.id }, { actor }) : null
          if (!current || current.version !== previous.version || current.updatedAt !== previous.updatedAt) {
            results.push({ key, status: 'conflict' })
            continue
          }
          ids.set(key, current.id)
          results.push({ key, id: current.id, status: 'unchanged' })
        } else {
          const { id, version, updatedAt } = await api.create({ ...scope, data: input.data }, { actor })
          saved.set(key, { input, id, version, updatedAt })
          ids.set(key, id)
          results.push({ key, id, status: 'created' })
        }
      } catch (error) {
        // An observer can fail after commit, before create returns the new ID.
        // Never repeat an uncertain write automatically.
        if (!previous && error instanceof OperationError &&
          (error.outcome === 'committed' || error.outcome === 'unknown' ||
            error.code === 'AFTER_COMMIT_FAILED' || error.code === 'OUTCOME_UNKNOWN')) {
          saved.set(key, 'unresolved')
          results.push({ key, status: 'unresolved' })
          continue
        }
        // Keep private document details out of scenario reports.
        results.push({ key, status: 'failed' })
      }
    }
    return results
  } finally {
    running.delete(saved)
  }
}
