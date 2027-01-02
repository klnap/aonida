import { fail } from '../errors.js'
import type { Field, Module } from './types.js'

/** Only outgoing declarations impose startup dependencies. Never infer reverse edges. */
export function validateOwnership(modules: readonly Module[], permissionOwner: (id: string) => string | undefined) {
  const models = new Map<string, string>()
  const resources = new Map<string, string>()
  const blocks = new Map<string, string>()
  const events = new Map<object, string>()
  const operations = new Map<string, string>()
  for (const owner of modules) {
    for (const model of owner.models ?? []) {
      models.set(model.id, owner.name)
      resources.set(model.id.toLowerCase(), owner.name)
    }
    for (const block of owner.blocks ?? []) blocks.set(block.id, owner.name)
    for (const event of owner.events ?? []) events.set(event, owner.name)
    for (const operation of owner.operations ?? []) operations.set(operation.name, owner.name)
  }

  for (const module of modules) {
    const required = new Set(module.modules?.required)
    function check(owner: string | undefined, subject: string) {
      if (owner && owner !== module.name && !required.has(owner)) {
        fail('MISSING_DEPENDENCY', `Module "${module.name}" must require "${owner}" for ${subject}. Add it to modules.required.`)
      }
    }
    function fields(list: readonly Field[], path: string) {
      for (const field of list) {
        const key = path + '.' + field.name
        if ('relationTo' in field && field.relationTo) check(models.get(field.relationTo), key)
        if ('targets' in field) for (const target of field.targets ?? []) check(models.get(target), key)
        if ('fields' in field && field.fields) fields(field.fields, key)
        if ('blocks' in field) for (const block of field.blocks ?? []) {
          if (typeof block === 'string') check(blocks.get(block), key)
          else fields(block.fields, key + '.' + block.id)
        }
        for (const operation of field.access?.write.operations ?? []) check(operations.get(operation), key)
      }
    }
    for (const model of module.models ?? []) fields(model.fields, model.id)
    for (const block of module.blocks ?? []) fields(block.fields, block.id)
    for (const extension of module.extensions ?? []) fields(extension.fields, extension.model)
    for (const hook of module.hooks ?? []) if (hook.model !== '*') check(models.get(hook.model), hook.model)
    for (const search of module.searchableFields ?? []) check(models.get(search.model), search.model)
    for (const operation of [...module.operations ?? [], ...module.workflows ?? []]) {
      const grants = [operation.access.permission, ...operation.access.additionalPermissions ?? [],
        ...('system' in operation ? operation.system?.access.permissions ?? [] : [])]
      for (const id of grants) {
        const owner = permissionOwner(id)
        if (owner !== 'core') check(owner, id)
        else {
          const resource = /^(?:field|model)\.([^.:]+)/.exec(id)?.[1]
          if (resource) check(resources.get(resource), id)
        }
      }
    }
    for (const flow of module.workflows ?? []) {
      if (flow.system?.event) check(events.get(flow.system.event), flow.name)
      for (const signal of flow.signals ?? []) check(events.get(signal.event), flow.name)
    }
  }
}
