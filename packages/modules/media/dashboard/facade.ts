import { useQuery } from '@tanstack/react-query'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { composeDashboardFacade } from 'aonida/dashboard/api/facade-hooks.js'
import { mediaCatalogOptions, type MediaViewState } from 'aonida/dashboard/api/media-state.js'

export const media = composeDashboardFacade({}, {
  useCatalog(state: MediaViewState = {}) {
    const models = useBootstrap(false).data?.models.filter(model => model.upload).map(model => model.id) ?? []
    return useQuery(mediaCatalogOptions(useDashboardClient(), state, models).options)
  },
})
