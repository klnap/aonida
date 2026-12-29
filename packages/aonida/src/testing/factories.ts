import { planFixtures, type FixtureRecord, type FixtureStep } from './fixture-plan.js'
import type { WriteInput } from '../application/document-api.js'
import type { Model } from '../models/types.js'

export interface FactoryContext {
  readonly key: string
  readonly sequence: number
  readonly now: string
  /** A repeatable sample in [0, 1) scoped to this record. */
  readonly random: () => number
}

type Data<M extends Model> = WriteInput<{ models: readonly [M] }, M['id'], 'create'>

interface Fixture<M extends Model> {
  readonly key: string
  readonly model: M['id']
  readonly data: Data<M>
}

interface Factory<M extends Model> {
  build(overrides?: Partial<Data<M>>): Fixture<M>
  buildMany(count: number, overrides?: Partial<Data<M>>): Fixture<M>[]
}

export interface FactoryRun {
  /** Order logical references using the models defined in this run, without writes. */
  plan(records: readonly FixtureRecord[]): readonly FixtureStep[]
  define<const M extends Model>(model: M, recipe: (context: FactoryContext) => Data<M>): Factory<M>
}

export interface FactoryOptions {
  readonly seed: number
  readonly now: string
}

/** Generate fixture values without importing project configuration or opening a database. */
export function factories({ seed, now }: FactoryOptions): FactoryRun {
  if (!Number.isSafeInteger(seed) || !Number.isFinite(Date.parse(now)) || !/(Z|[+-]\d\d:\d\d)$/.test(now))
    throw new TypeError('Provide an integer seed and a timestamp with an explicit time zone.')
  const clock = new Date(now).toISOString()
  const models = new Map<string, Model>()
  const sequences = new Map<string, number>()

  return {
    plan: records => planFixtures(models, records),
    define<const M extends Model>(model: M, recipe: (context: FactoryContext) => Data<M>) {
      if (models.has(model.id) && models.get(model.id) !== model)
        throw new TypeError('Conflicting fixture model ' + model.id)
      models.set(model.id, model)
      const fields = new Set(model.fields.map(field => field.name))
      function build(overrides: Partial<Data<M>> = {}): Fixture<M> {
        const sequence = (sequences.get(model.id) ?? 0) + 1
        const key = model.id + ':' + sequence
        let state = 2166136261
        for (const character of seed + ':' + key) state = Math.imul(state ^ character.charCodeAt(0), 16777619)
        const random = () => {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0
          return state / 4294967296
        }
        const data = { ...recipe({ key, sequence, now: clock, random }), ...overrides }
        for (const name of Object.keys(data)) {
          if (!fields.has(name)) throw new TypeError('Unknown fixture field ' + model.id + '.' + name)
        }
        const record = { key, model: model.id, data: structuredClone(data) }
        sequences.set(model.id, sequence)
        return record
      }
      return {
        build,
        buildMany(count: number, overrides?: Partial<Data<M>>) {
          if (!Number.isSafeInteger(count) || count < 0 || count > 10000)
            throw new RangeError('Fixture count must be between 0 and 10,000.')
          return Array.from({ length: count }, () => build(overrides))
        },
      }
    },
  }
}
