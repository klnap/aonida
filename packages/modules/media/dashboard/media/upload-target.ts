import type { DashboardModel } from 'aonida/contracts/dashboard'

export function resolveUploadTarget<T extends Pick<DashboardModel, 'id' | 'upload'>>(
  models: readonly T[], collection: string | undefined, choice: string,
) {
  const model = collection ? models.find(item => item.id === collection) : models.length === 1 ? models[0] : undefined
  const destinations = model?.upload?.destinations
  const preferred = choice || model?.upload?.defaultDestination
  const destination = !choice && destinations?.length === 1 ? destinations[0]
    : preferred && destinations?.includes(preferred) ? preferred : undefined
  return { model, destinations, destination, enabled: Boolean(model?.upload && ((destinations === undefined && !choice) || destination)) }
}
