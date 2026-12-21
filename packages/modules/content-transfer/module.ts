import type { JobDefinition } from '../jobs/jobs.js'
import type { Module } from 'aonida/models/types'
import { currentImportExportAuthorization } from './authorization.js'
import { createImportExportAPI, createImportExportBackgroundAPI } from './content-transfer.js'

export { importExportAuthorization } from './authorization.js'
export { executeImport, exportContent, parseImportExportJson, parseImportExportCsv, serializeImportExportJson, serializeImportExportCsv } from './content-transfer.js'

/** Register in AppDefinition.modules to enable import and export. */
export const importExportModule: Module = {
  name: 'content-transfer',
  initializeImportExport({ api, schema, accessManagement, options, background }) {
    const transfer = createImportExportAPI(api, schema, options)
    const storage = background?.storage
    if (!background || storage?.durable !== true || storage.capabilities.publiclyReadable !== false) {
      return { api: transfer }
    }
    const jobs = createImportExportBackgroundAPI(transfer, {
      ...background, storage,
      authorize: (ownerId, model, locale, stage, operation, queryFields) =>
        currentImportExportAuthorization(accessManagement, api, schema, ownerId, model, locale, stage, operation, queryFields),
    }, new Set(schema.models.filter(model => model.encryptedPaths).map(model => model.id)))
    return { api: transfer, background: { api: jobs.api, jobs: jobs.jobs as readonly JobDefinition[] } }
  },
  permissions: [
    { id: 'transfer:import', resource: 'transfer', action: 'import', label: 'Import content', group: 'content' },
    { id: 'transfer:export', resource: 'transfer', action: 'export', label: 'Export content', group: 'content' },
  ],
}
