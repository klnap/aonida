import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { factories, type FactoryRun } from './factories.js'
import type { FixtureRecord } from './fixture-plan.js'

const scenarioName = /^[a-z][a-z0-9-]{0,63}$/

export type SeedScenario = (run: FactoryRun) => readonly FixtureRecord[]

export interface SeedScenarioOptions {
  readonly seed?: number
  readonly now?: string
}

export async function loadSeedScenario(
  root: string,
  name: string,
  options: SeedScenarioOptions = {},
  fail: (message: string) => Error = message => new Error(message),
) {
  if (process.env.NODE_ENV === 'production') throw fail('Seed scenarios are unavailable in production.')
  if (typeof name !== 'string' || !scenarioName.test(name)) throw fail('Use a lowercase local seed scenario name.')
  if (!options || typeof options !== 'object' || Array.isArray(options) ||
      Object.keys(options).some(key => key !== 'seed' && key !== 'now'))
    throw fail('Use only the supported seed and now options.')
  const directory = join(root, 'seeds')
  const info = await lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!info?.isDirectory()) throw fail('Expected a local seeds directory.')
  const entries = await readdir(directory, { withFileTypes: true })
  const scenarios = entries.filter(entry => entry.isFile() && entry.name.endsWith('.ts'))
    .map(entry => entry.name.slice(0, -3)).filter(id => scenarioName.test(id))
  if (!scenarios.includes(name)) throw fail('Unknown scenario. Run seed --list.')
  const seed = options.seed ?? 0
  const now = options.now ?? '2000-01-01T00:00:00.000Z'
  const run = factories({ seed, now })
  const scenario = (await import(pathToFileURL(join(directory, name + '.ts')).href)).default
  if (typeof scenario !== 'function') throw fail('Export a default seed scenario function.')
  const records = scenario(run) as ReturnType<SeedScenario>
  if (!Array.isArray(records)) throw fail('A seed scenario must return an array of fixture records.')
  const steps = run.plan(records)
  return { scenario: name, seed, records, steps }
}

export async function inspectSeeds(root: string, args: readonly string[], fail: (message: string) => Error) {
  if (process.env.NODE_ENV === 'production') throw fail('Seed scenarios are unavailable in production.')
  const [name, mode, option, value] = args
  const listing = !args.length || name === '--list' && args.length === 1
  if (!listing && (!name || !scenarioName.test(name) || mode !== '--plan' ||
      !(args.length === 2 || args.length === 4 && option === '--seed' && value !== undefined &&
        /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value))))) {
    throw fail('Use seed --list or seed <name> --plan [--seed integer].')
  }
  const directory = join(root, 'seeds')
  const info = await lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (info && !info.isDirectory()) throw fail('Expected a local seeds directory.')
  const entries = info ? await readdir(directory, { withFileTypes: true }) : []
  const scenarios = entries.filter(entry => entry.isFile() && entry.name.endsWith('.ts'))
    .map(entry => entry.name.slice(0, -3)).filter(id => scenarioName.test(id)).sort()
  if (listing) return { scenarios }
  if (!name || !scenarios.includes(name)) throw fail('Unknown scenario. Run seed --list.')
  const { seed, steps } = await loadSeedScenario(root, name, { seed: Number(value ?? 0) }, fail)
  return { scenario: name, seed, records: steps.map(({ key, model, dependencies, locale }) =>
    ({ key, model, dependencies, locale, status: 'planned' })) }
}
