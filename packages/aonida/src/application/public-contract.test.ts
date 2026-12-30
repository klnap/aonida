import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'vite-plus/test'
import type { PublicQuerySchema } from '@aonida/sdk/contracts'
import { comparePublicContracts, createPublicContractBaseline, parsePublicContractBaseline, renderPublicContractReport } from './public-contract.js'

const schema = (fields: PublicQuerySchema['models'][number]['fields']): PublicQuerySchema => ({
  locales: [], cursor: false, models: [{ id: 'articles', single: false, publishing: false,
    lifecycle: { drafts: false, revisions: false }, localization: 'disabled', search: false, searchFields: [], fields }],
})

const title = (overrides: Partial<PublicQuerySchema['models'][number]['fields'][number]> = {}) => ({
  name: 'title', type: 'text', dataType: 'string', localized: false, required: false, nullable: true,
  filterable: true, filter: ['contains', 'equals'], sort: true, ...overrides,
})

const baseline = (fields = [title()]) => createPublicContractBaseline({ project: 'example-app', frameworkVersion: '1.2.3', model: 'articles', schema: schema(fields) })

describe('public model contract comparison', () => {
  test('reports selection, filter, and sort losses as separate breaking changes', () => {
    const report = comparePublicContracts(baseline(), baseline([title({ filter: ['equals'], sort: false })]))
    expect(report.changes.map(item => [item.change, item.path, item.operation])).toEqual([
      ['breaking', 'title', 'filter'], ['breaking', 'title', 'sort'],
    ])
    const removed = comparePublicContracts(baseline(), baseline([]))
    expect(removed.changes).toMatchObject([{ change: 'breaking', path: 'title', operation: 'selection' }])
  })

  test('reports new fields for exposure review and new operators as additive', () => {
    const candidate = baseline([title({ filter: ['contains', 'equals', 'startsWith'] }),
      { ...title(), name: 'subtitle', filter: [], filterable: false, sort: false }])
    expect(comparePublicContracts(baseline(), candidate).changes).toEqual([
      { change: 'exposure', path: 'subtitle', operation: 'selection', reason: 'A field is newly present in the public query projection.', nextStep: 'Review whether this field should be exposed publicly.' },
      { change: 'additive', path: 'title', operation: 'filter', reason: 'The startsWith filter operator is newly available.', nextStep: 'No action required for existing consumers.' },
    ])
  })

  test('reports incompatible field semantics as unknown and stable field order as unchanged', () => {
    expect(comparePublicContracts(baseline(), baseline([title({ type: 'number', dataType: 'number' })])).changes)
      .toMatchObject([{ change: 'unknown', operation: 'field-semantics' }])
    const reordered = baseline([{ ...title(), name: 'summary' }, title()])
    const same = comparePublicContracts(reordered, baseline([title(), { ...title(), name: 'summary' }]))
    expect(same.status).toBe('unchanged')
    expect(renderPublicContractReport(same)).toContain('Authorization, storage and downstream consumers are unassessed')
  })

  test('lists field capabilities when a model becomes public', () => {
    const unavailable = createPublicContractBaseline({ project: 'example-app', frameworkVersion: '1.2.3',
      model: 'articles', schema: { locales: [], cursor: false, models: [] } })
    const report = comparePublicContracts(unavailable, baseline())
    expect(report.changes).toEqual([
      { change: 'exposure', path: 'articles', operation: 'model', reason: 'The model is newly available in the public query projection.', nextStep: 'Review whether the model should be exposed publicly.' },
      { change: 'exposure', path: 'title', operation: 'filter', reason: 'The contains filter is newly available in the public query projection.', nextStep: 'Review whether this filter capability should be exposed publicly.' },
      { change: 'exposure', path: 'title', operation: 'filter', reason: 'The equals filter is newly available in the public query projection.', nextStep: 'Review whether this filter capability should be exposed publicly.' },
      { change: 'exposure', path: 'title', operation: 'selection', reason: 'A field is newly present in the public query projection.', nextStep: 'Review whether this field should be exposed publicly.' },
      { change: 'exposure', path: 'title', operation: 'sort', reason: 'The field is newly available for sorting in the public query projection.', nextStep: 'Review whether this sorting capability should be exposed publicly.' },
    ])
  })

  test('reports a removed public model without inferring field level impact', () => {
    const report = comparePublicContracts(baseline(), createPublicContractBaseline({ project: 'example-app', frameworkVersion: '1.2.3',
      model: 'articles', schema: { locales: [], cursor: false, models: [] } }))
    expect(report.changes).toMatchObject([{ change: 'breaking', path: 'articles', operation: 'model' }])
  })

  test('compares nested fields and leaves removed relationship targets unknown', () => {
    const nested = { ...title({ name: 'details', type: 'group', dataType: 'object' }),
      fields: [title({ name: 'headline' })] }
    expect(comparePublicContracts(baseline([nested]), baseline([{ ...nested, fields: [] }])).changes)
      .toMatchObject([{ change: 'breaking', path: 'details.headline', operation: 'selection' }])

    const relationship = { ...title({ name: 'author', type: 'relationship', dataType: 'relationship' }), relationTo: 'authors' }
    expect(comparePublicContracts(baseline([relationship]), baseline([])).changes)
      .toMatchObject([{ change: 'unknown', path: 'author', operation: 'field-semantics' }])
  })

  test('rejects malformed, incompatible, and foreign snapshots', () => {
    const stored = JSON.stringify(baseline())
    expect(parsePublicContractBaseline(stored)).toEqual(baseline())
    expect(() => parsePublicContractBaseline('{')).toThrow('not valid JSON')
    expect(() => parsePublicContractBaseline(JSON.stringify({ ...baseline(), version: 3 }))).toThrow('incompatible')
    expect(() => parsePublicContractBaseline(JSON.stringify({ ...baseline(), version: 1, projectIdentity: undefined }))).toThrow('incompatible')
    expect(() => comparePublicContracts({ ...baseline(), project: 'other-app' }, baseline())).toThrow('different project')
    expect(() => comparePublicContracts({ ...baseline(), frameworkVersion: '0.9.0' }, baseline())).toThrow('incompatible')
    const unverified = createPublicContractBaseline({ project: 'example-app', frameworkVersion: null, model: 'articles', schema: schema([title()]) })
    expect(() => comparePublicContracts(unverified, unverified)).toThrow('incompatible or unverified')
    expect(() => comparePublicContracts({ ...baseline(), capabilities: [{ ...title(), path: 'title' }] }, baseline())).toThrow('Invalid public contract capability')
    expect(() => parsePublicContractBaseline(JSON.stringify({ ...baseline(), capabilities: [{ ...baseline().capabilities[0], filters: ['injected\nmessage'] }] })))
      .toThrow('Invalid public contract capability')
    expect(() => parsePublicContractBaseline(JSON.stringify({ ...baseline(), modelAvailable: false }))).toThrow('incompatible')
  })

  test('rejects same-name baselines from another origin but accepts another checkout of this repository', () => {
    const makeProject = (origin: string) => {
      const root = mkdtempSync(join(tmpdir(), 'aonida-contract-origin-'))
      execFileSync('git', ['init', '--quiet'], { cwd: root })
      execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: root })
      return root
    }
    const firstRoot = makeProject('https://github.com/example/shared.git')
    const secondRoot = makeProject('git@github.com:example/shared.git')
    const foreignRoot = makeProject('https://github.com/other/shared.git')
    const from = (projectRoot: string) => createPublicContractBaseline({ project: 'shared-app', projectRoot,
      frameworkVersion: '1.2.3', model: 'articles', schema: schema([title()]) })
    try {
      const first = from(firstRoot)
      const secondCheckout = from(secondRoot)
      expect(secondCheckout.projectIdentity).toBe(first.projectIdentity)
      expect(comparePublicContracts(first, secondCheckout).status).toBe('unchanged')
      expect(() => comparePublicContracts(first, from(foreignRoot))).toThrow('different project origin')
      expect(JSON.stringify(first)).not.toContain(firstRoot)
    } finally {
      for (const root of [firstRoot, secondRoot, foreignRoot]) rmSync(root, { force: true, recursive: true })
    }
  })

  test('bounds the human summary and keeps breaking changes ahead of new exposure', () => {
    const fields = Array.from({ length: 15 }, (_, index) => title({ name: 'added' + index }))
    const report = comparePublicContracts(baseline(), baseline(fields))
    const snapshot = JSON.stringify(report)
    const summary = renderPublicContractReport(report)
    expect(summary.split('\n')).toHaveLength(15)
    expect(summary.split('\n')[1]).toContain('breaking: title (selection)')
    expect(summary).toContain(`${report.changes.length - 12} more changes. Use --json`)
    expect(JSON.stringify(report)).toBe(snapshot)
  })

  test('bounds serialized snapshots before accepting them', () => {
    expect(() => parsePublicContractBaseline(' '.repeat(128 * 1024 + 1))).toThrow('supported size')
  })
})
