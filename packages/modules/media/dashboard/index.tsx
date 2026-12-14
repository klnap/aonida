import { AssetPicker } from './media/media-picker.js'
import { AssetUsageControl } from './media/media-usage.js'
import { AssetUsagePreview } from './media/media-preview.js'
import { GalleryItem } from './media/gallery-item.js'
import { MediaPlayer } from '../ui/index.js'
import { asUsage } from './media/media-preview.js'
import { defaultUsage } from './media/media-usage.js'
import { defineDashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { MediaDetailRoute, MediaLibraryRoute } from './media/media-route.js'
import { lazy } from 'react'
import type { ReactNode } from 'react'
import { MediaEditorContext } from './media/media-editor-slot.js'

const MediaEditor = lazy(() => import('./media/media-editor.js').then(module => ({ default: module.MediaEditor })))
function MediaProvider({ children }: { children: ReactNode }) {
  return <MediaEditorContext.Provider value={MediaEditor}>{children}</MediaEditorContext.Provider>
}

export default defineDashboardExtension({
  id: 'media',
  modelContributions: { 'media': { AssetPicker, AssetUsageControl, AssetUsagePreview, GalleryItem, MediaEditor, MediaPlayer, asUsage, defaultUsage } },
  provider: MediaProvider,
  views: { MediaLibraryRoute, MediaDetailRoute },
})
