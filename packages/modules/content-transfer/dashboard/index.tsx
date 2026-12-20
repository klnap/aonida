import { ContentTransferDrawer } from './content-transfer-drawer.js'
import { DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'

export default DashboardExtension({
  id: 'content-transfer',
  module: 'content-transfer',
  modelContributions: { 'content-transfer': { ContentTransferDrawer } },
})
