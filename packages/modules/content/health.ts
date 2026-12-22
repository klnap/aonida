import { OperationError } from 'aonida/errors'
import type { CompiledField, CompiledModel, CompiledSchema } from 'aonida/models/schema'
import type { DatabaseOperations } from 'aonida/database'
import type { RichTextFeatureRegistry } from './rich-text/features.js'
import type { LocalTransactionAPI, OperationContext } from './types.js'
import { effectiveModelLocales } from '../localization/localization.js'
import { localizationReadiness, overlayFields } from './localization.js'
import { referenceIssues, referenceProjections } from './integrity.js'
import { inspectReferences } from './references.js'
import type { ContentReference } from './references.js'
import type { IntegrityIssue } from './integrity-types.js'

export function healthCategory(issue: IntegrityIssue) {
  if (issue.code.startsWith('TRANSLATION_') || issue.ruleId === 'health.outdated') return 'localization'
  if (issue.code.startsWith('REFERENCE_') || issue.code === 'MEDIA_UNAVAILABLE') return 'relationships'
  return issue.ruleId?.startsWith('health.') ? 'publication' : 'validation'
}

function safe(fields: readonly CompiledField[]): CompiledField[] {
  return fields.filter(field => !field.sensitive && !field.encrypted).map(field => ({
    ...field, ...(field.fields && { fields: safe(field.fields) }),
    ...(field.blocks && { blocks: field.blocks.map(block => ({ ...block, fields: safe(block.fields) })) }),
  }))
}

// Pure, page-bounded preflight. No save hooks, application validators or repairs.
export async function inspectHealthPage(db: DatabaseOperations, api: LocalTransactionAPI, schema: CompiledSchema,
  richText: RichTextFeatureRegistry, model: CompiledModel, ids: string[], stage: 'draft' | 'published',
  selected: string | undefined, context: OperationContext, canInspect: (target: CompiledModel) => boolean) {
  const issues = new Map(ids.map(id => [id, [] as IntegrityIssue[]]))
  if (!ids.length) return issues
  const fields = safe(model.fields)
  const state = model.localization !== 'none' ? await db.localization?.read() : undefined
  const locales = state ? effectiveModelLocales(model, state) : []
  const codes = selected ? [selected] : locales
  if (codes.length > 32) throw new OperationError('QUERY_VALIDATION_ERROR', 'Select one language to inspect a large catalog.')
  const snapshots = await db.getLifecycleSnapshots({ model: model.id, ids })
  const uploads = new Set(schema.models.filter(candidate => candidate.upload).map(item => item.id))
  const features = new Set(['table', 'taskList', 'media', ...richText.definitions.filter(item => item.referenceFree).map(item => item.name)])
  const references = new Map<string, { refs: ContentReference[]; locale?: string; scope: 'shared' | 'localized' }>()
  let count = 0
  function report(id: string, ruleId: string, severity: IntegrityIssue['severity'], message: string, locale?: string) {
    issues.get(id)!.push({ field: '', documentId: id, severity, code: 'QUALITY_RULE', ruleId,
      scope: locale ? 'localized' : 'shared', ...(locale && { locale }), message })
  }
  for (const snapshot of snapshots) {
    const id = snapshot.id
    const findings = issues.get(id)!
    const variants = referenceProjections(model, snapshot, stage, locales)
    if (model.publishing && stage === 'draft' && !snapshot.published && snapshot.working &&
        Date.now() - Date.parse(snapshot.working.updatedAt) >= 30 * 86400000) {
      report(id, 'health.oldDraft', 'info', 'Review the unpublished draft. Its shared record has not changed in 30 days.')
    }
    const parent = stage === 'draft' ? snapshot.working : snapshot.published
    if (!parent) continue
    for (const code of codes) if (!variants.some(item => item.locale === code)) findings.push({
      documentId: id, field: '', scope: 'localized', locale: code, severity: 'warning', code: 'TRANSLATION_MISSING',
      message: 'Create the missing translation.',
    })
    for (const variant of [{ shared: parent.data, localized: {}, locale: undefined }, ...variants.filter(item => item.locale && codes.includes(item.locale))]) {
      const locale = variant.locale
      const scope = locale ? 'localized' : 'shared'
      const values = overlayFields(variant.shared, variant.localized, fields)
      const details = { documentId: id, scope, ...(locale && { locale }) } as const
      for (const issue of localizationReadiness(fields, values, { ...details, richText }).issues) {
        findings.push({ ...details, field: issue.field, code: issue.code, severity: 'blocking', message: 'Check the field against its definition.' })
      }
      const analysis = inspectReferences({ ...model, fields }, variant[scope], uploads, features)
      for (const field of analysis.invalid) findings.push({ ...details, field, code: 'INVALID_FIELD', severity: 'blocking', message: 'Check the link format.' })
      for (const field of analysis.unsupported) findings.push({ ...details, field, code: 'REFERENCE_UNSUPPORTED', severity: 'info', message: 'Review the reference manually.' })
      const key = locale ?? ''
      const group = references.get(key) ?? { refs: [], scope, ...(locale && { locale }) }
      for (const ref of analysis.references) {
        const target = schema.models.find(item => item.id === ref.model)
        if (!target || !canInspect(target) || target.access?.read !== undefined) continue
        if (++count > 2000) throw new OperationError('QUERY_VALIDATION_ERROR', 'Too many references. Narrow the health inspection.')
        group.refs.push({ ...ref, path: id + '/' + ref.path })
      }
      references.set(key, group)
    }
  }
  for (const group of references.values()) {
    if (!group.refs.length) continue
    const found = await referenceIssues(db, schema, model, '', { references: group.refs, unsupported: [] }, {
      stage: model.publishing ? 'published' : stage, requireMedia: true, publicInspection: stage === 'published', scope: group.scope,
      ...(group.locale ? { locale: group.locale } : selected ? { locale: selected } : {}), requiredLocales: codes,
    })
    for (const issue of found) {
      const offset = issue.field.indexOf('/')
      const documentId = issue.field.slice(0, offset)
      issues.get(documentId)!.push({ ...issue, field: issue.field.slice(offset + 1), documentId, severity: 'blocking' })
    }
  }
  if (stage === 'draft' && model.publishing) {
    const source = schema.translationDrift?.sourceLocale
    if (source && locales.includes(source) && fields.length === model.fields.length) for (const locale of codes) {
      if (locale === source) continue
      const counts = await api.getTranslationCounts({ model: model.id, ids, reviewLocale: locale, context, stage })
      for (const { id, coverage } of counts) {
        if (!coverage || issues.get(id)!.some(item => item.locale === locale && item.code === 'TRANSLATION_MISSING')) continue
        if (coverage.translated < coverage.applicable) issues.get(id)!.push({ documentId: id, scope: 'localized', locale,
          code: 'TRANSLATION_MISSING', severity: 'warning', field: '', message: 'Finish the translation.' })
        if (coverage.outdated) report(id, 'health.outdated', 'warning', 'Compare the translation with the changed source.', locale)
        if (coverage.unreviewed) issues.get(id)!.push({ documentId: id, scope: 'localized', locale,
          code: 'TRANSLATION_REVIEW_NEEDED', severity: 'info', field: '', message: 'Review translated fields.' })
      }
    }
    for (const item of await db.scheduleFindings?.(model.id, ids) ?? []) {
      if (selected && item.locales.length && !item.locales.includes(selected)) continue
      report(item.id, item.status === 'failed' ? 'health.failed' : 'health.conflict', 'warning', 'Inspect the publication schedule and confirm the current version.')
    }
  }
  return issues
}
