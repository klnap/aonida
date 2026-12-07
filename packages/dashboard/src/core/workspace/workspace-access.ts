import { supportsTrash } from '@klnap/cms-backend/dashboard-contract'
import { DashboardRequestError } from '@klnap/cms-backend/dashboard-contract'
import type { DashboardModel } from '@klnap/cms-backend/dashboard-contract'

export function modelInPerspective(model: DashboardModel, stage: 'draft' | 'published'): boolean {
  return stage === 'draft' || model.publishing
}

export function workspaceAccess(models: readonly DashboardModel[], stage: 'draft' | 'published') {
  const available = models.filter(model => modelInPerspective(model, stage))
  return {
    models: available,
    media: available.some(model => model.upload),
    health: available.some(model => !model.upload),
    trash: stage === 'draft' && available.some(supportsTrash),
  }
}

export function isUnavailableResource(error: unknown): boolean {
  return error instanceof DashboardRequestError && [401, 403, 404, 410].includes(error.status)
}
