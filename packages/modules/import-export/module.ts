import type { Module } from '@aonida/runtime'

/** Register in Config.modules to expose the runtime transfer service. */
export const contentTransferModule: Module = { id: 'content-transfer', permissions: [
  { id: 'transfer:import', resource: 'transfer', action: 'import', label: 'Import content', group: 'content' },
  { id: 'transfer:export', resource: 'transfer', action: 'export', label: 'Export content', group: 'content' },
] }
