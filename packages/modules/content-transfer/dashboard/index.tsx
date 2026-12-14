import { ContentTransferDrawer } from './content-transfer-drawer.js'
import { defineDashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'

export default defineDashboardExtension({
  id: 'content-transfer',
  module: 'content-transfer',
  modelContributions: { 'content-transfer': { ContentTransferDrawer } },
})
