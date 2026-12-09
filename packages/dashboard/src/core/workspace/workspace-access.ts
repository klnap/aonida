import { supportsTrash } from '@aonida/backend/dashboard-contract'
import { DashboardRequestError } from '@aonida/backend/dashboard-contract'
import type { DashboardModel } from '@aonida/backend/dashboard-contract'

export function modelInPerspective(model: DashboardModel, stage: 'draft' | 'published'): boolean {
  return model.access?.read !== false && (stage === 'draft' || model.publishing && model.access?.published !== false)
}

export function workspaceAccess(models: readonly DashboardModel[], stage: 'draft' | 'published') {
  const available = models.filter(model => modelInPerspective(model, stage))
  const roleScoped = available.some(model => model.access !== undefined)
  return {
    models: available,
    media: available.some(model => model.upload),
    health: !roleScoped && available.some(model => !model.upload),
    trash: stage === 'draft' && available.some(model => model.access ? model.access.trash : supportsTrash(model)),
  }
}

export function isUnavailableResource(error: unknown): boolean {
  return error instanceof DashboardRequestError && [401, 403, 404, 410].includes(error.status)
}
