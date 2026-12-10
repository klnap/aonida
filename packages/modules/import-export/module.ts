import type { JobDefinition, Module } from '@aonida/runtime'
import { currentTransferAuthorization } from './authorization.js'
import { createContentTransferAPI, createContentTransferBackgroundAPI } from './content-transfer.js'

export { transferAuthorization } from './authorization.js'
export { executeContentImport, exportContentTransfer, parseContentTransferJson, parseTransferCsv, serializeContentTransferJson, serializeTransferCsv } from './content-transfer.js'

/** Register in Config.modules to enable Content Transfer. */
export const contentTransferModule: Module = {
  id: 'content-transfer',
  initializeContentTransfer({ api, schema, accessManagement, options, background }) {
    const transfer = createContentTransferAPI(api, schema, options)
    if (!background?.storage.some(adapter => adapter.durable === true && adapter.capabilities.publiclyReadable === false)) {
      return { api: transfer }
    }
    const jobs = createContentTransferBackgroundAPI(transfer, {
      ...background,
      authorize: (ownerId, model, locale, stage, operation, queryFields) =>
        currentTransferAuthorization(accessManagement, api, schema, ownerId, model, locale, stage, operation, queryFields),
    })
    return { api: transfer, background: { api: jobs.api, jobs: jobs.jobs as readonly JobDefinition[] } }
  },
  permissions: [
    { id: 'transfer:import', resource: 'transfer', action: 'import', label: 'Import content', group: 'content' },
    { id: 'transfer:export', resource: 'transfer', action: 'export', label: 'Export content', group: 'content' },
  ],
}
