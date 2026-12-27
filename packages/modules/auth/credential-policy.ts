import { OperationError } from 'aonida/errors'
import type { CompiledField, CompiledModel } from 'aonida/models/schema'
import type { ManagementCredentialCreateInput } from './management-contracts.js'

/** Read current project settings only when validating publishable grants. */
export function credentialPolicy<Project>(
  models: readonly CompiledModel[],
  canonicalLocaleCode: (code: string) => string,
  projectSettings: () => Promise<Project>,
  effectiveModelLocales: (model: CompiledModel, project: Project) => readonly string[],
) {
  function canonicalCredentialInput(input: ManagementCredentialCreateInput): ManagementCredentialCreateInput {
    const scope = (value: '*' | readonly string[]) => {
      if (value === '*') return value
      const locales = value.map(canonicalLocaleCode)
      if (new Set(locales).size !== locales.length) throw new OperationError('INVALID_OPERATION', 'Choose each credential locale only once.')
      return locales
    }
    return { ...input, locales: scope(input.locales),
      ...(input.contentGrants ? { contentGrants: input.contentGrants.map(grant => ({ ...grant, locales: scope(grant.locales) })) } : {}) }
  }
  const validateContentKeyGrants = async (kind: 'secret' | 'publishable', input: ManagementCredentialCreateInput, requireSecretFields = false) => {
    if (kind === 'secret') {
      if (input.contentGrants !== undefined) throw new OperationError('INVALID_OPERATION', 'Field grants are configured separately for Secret Keys.')
      if (input.fieldGrants === undefined) {
        if (requireSecretFields) throw new OperationError('INVALID_OPERATION', 'Secret Keys require an explicit field permission matrix.')
        return
      }
      const seenModels = new Set<string>()
      for (const grant of input.fieldGrants) {
        const model = models.find(candidate => candidate.id === grant.model)
        if (!model || seenModels.has(grant.model) || input.models !== '*' && !input.models.includes(grant.model)) {
          throw new OperationError('INVALID_OPERATION', `Model "${grant.model}" is not in this Secret Key's model scope.`)
        }
        seenModels.add(grant.model)
        const available = new Set(secretFieldPaths(model.fields))
        const seenPaths = new Set<string>()
        for (const field of grant.fields) {
          if (!available.has(field.path) || seenPaths.has(field.path)) throw new OperationError('INVALID_OPERATION', `Field "${field.path}" is not a unique field in model "${model.id}".`)
          seenPaths.add(field.path)
        }
      }
      return
    }
    if (input.fieldGrants !== undefined) throw new OperationError('INVALID_OPERATION', 'Field grants are configured separately for Secret Keys.')
    if (!input.contentGrants?.length) throw new OperationError('INVALID_OPERATION', 'Choose at least one explicitly public model grant.')
    const project = await projectSettings()
    const seenModels = new Set<string>()
    for (const grant of input.contentGrants) {
      const model = models.find(candidate => candidate.id === grant.model)
      if (!model?.contentPublic || seenModels.has(grant.model) || input.models !== '*' && !input.models.includes(grant.model)) {
        throw new OperationError('INVALID_OPERATION', `Model "${grant.model}" is not in this Publishable Key's public model allowlist.`)
      }
      seenModels.add(grant.model)
      if (model.singleton ? grant.operations.some(operation => operation !== 'singleton') : grant.operations.includes('singleton')) {
        throw new OperationError('INVALID_OPERATION', `The operation grant for "${model.id}" does not match its collection or singleton type.`)
      }
      const effective = effectiveModelLocales(model, project)
      if (grant.locales !== '*' && grant.locales.some(locale => !effective.includes(locale) || input.locales !== '*' && !input.locales.includes(locale))) {
        throw new OperationError('INVALID_OPERATION', `A locale grant for "${model.id}" is outside the configured locale scope.`)
      }
      const paths = new Set<string>()
      const available = new Map<string, CompiledField>()
      const visit = (fields: readonly CompiledField[]) => { for (const field of fields) { available.set(field.path, field); visit(field.fields ?? []); for (const block of field.blocks ?? []) visit(block.fields) } }
      visit(model.fields)
      for (const fieldGrant of grant.fields) {
        const field = available.get(fieldGrant.path)
        if (!field?.content?.public || paths.has(fieldGrant.path) || fieldGrant.filter && !field.content.filter?.length || fieldGrant.sort && field.content.sort !== true || fieldGrant.search && field.content.search !== true) {
          throw new OperationError('INVALID_OPERATION', `Field "${fieldGrant.path}" is not explicitly public with the requested query capabilities.`)
        }
        paths.add(fieldGrant.path)
      }
    }
  }

  function secretFieldPaths(fields: readonly CompiledField[]): string[] {
    return fields.flatMap(field => {
      return [field.path, ...secretFieldPaths(field.fields ?? []), ...(field.blocks ?? []).flatMap(block => secretFieldPaths(block.fields))]
    })
  }

  return { canonicalCredentialInput, validateContentKeyGrants }
}
