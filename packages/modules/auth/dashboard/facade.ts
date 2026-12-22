import { useBootstrap } from 'aonida/dashboard/api/dashboard-queries.js'
import { composeDashboardFacade } from 'aonida/dashboard/api/facade-hooks.js'

// Subscribe to the host's session snapshot. Permission controls never initiate a request.
export const auth = composeDashboardFacade({}, {
  useUser() {
    const { data } = useBootstrap(false)
    return data?.authentication?.status === 'authenticated' ? data.authentication.account : undefined
  },
  useActor() {
    const { data } = useBootstrap(false)
    if (data?.authentication?.status !== 'authenticated' || !data.workspaceIdentity) return
    return { type: 'user' as const, id: data.workspaceIdentity, superAdmin: data.administrator === true, permissions: data.permissions ?? [] }
  },
  useCan(permission: string) {
    const { data } = useBootstrap(false)
    return data?.authentication?.status === 'authenticated' && data.permissions?.includes(permission) === true
  },
})
