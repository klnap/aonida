import { useDashboardExtensions } from './dashboard-actions.js'
import type { ComponentType } from 'react'

export interface DashboardModelContributions {
  readonly 'content': {
    readonly DocumentHistory: typeof import('@aonida/modules/content/dashboard/document-history.js').DocumentHistory
    readonly PublicationScheduleModal: typeof import('@aonida/modules/content/dashboard/publication-schedule-modal.js').PublicationScheduleModal
    readonly diffContent: typeof import('@aonida/modules/browser').diffContent
    readonly ConflictResolution: typeof import('@aonida/modules/content/dashboard/revision-review.js').ConflictResolution
    readonly DocumentJsonModal: typeof import('@aonida/modules/content/dashboard/document-json-modal.js').DocumentJsonModal
    readonly IntegrityDrawer: typeof import('@aonida/modules/content/dashboard/integrity-drawer.js').IntegrityDrawer
    readonly RemovalImpactDrawer: typeof import('@aonida/modules/content/dashboard/integrity-drawer.js').RemovalImpactDrawer
    readonly RevisionChangeList: typeof import('@aonida/modules/content/dashboard/revision-review.js').RevisionChangeList
    readonly RevisionValue: typeof import('@aonida/modules/content/dashboard/revision-review.js').RevisionValue
    readonly RichTextFieldEditor: ComponentType<Parameters<typeof import('@aonida/modules/content/dashboard/rich-text-editor.js').RichTextFieldEditor>[0]>
    readonly RichTextReadOnly: ComponentType<Parameters<typeof import('@aonida/modules/content/dashboard/rich-text-readonly.js').RichTextReadOnly>[0]>
    readonly integrityFieldKey: typeof import('@aonida/modules/content/dashboard/integrity-drawer.js').integrityFieldKey
    readonly revisionChanges: typeof import('@aonida/modules/content/dashboard/revision-review.js').revisionChanges
    readonly revisionScopes: typeof import('@aonida/modules/content/dashboard/revision-review.js').revisionScopes
    readonly revisionValue: typeof import('@aonida/modules/content/dashboard/revision-review.js').revisionValue
    readonly workspaceValues: typeof import('@aonida/modules/content/dashboard/revision-review.js').workspaceValues
  }
  readonly 'media': {
    readonly AssetPicker: typeof import('@aonida/modules/media/dashboard/media/media-picker.js').AssetPicker
    readonly AssetUsageControl: typeof import('@aonida/modules/media/dashboard/media/media-usage.js').AssetUsageControl
    readonly AssetUsagePreview: typeof import('@aonida/modules/media/dashboard/media/media-preview.js').AssetUsagePreview
    readonly GalleryItem: typeof import('@aonida/modules/media/dashboard/media/gallery-item.js').GalleryItem
    readonly MediaEditor: ComponentType<Parameters<typeof import('@aonida/modules/media/dashboard/media/media-editor.js').MediaEditor>[0]>
    readonly MediaPlayer: typeof import('@aonida/modules/media/ui').MediaPlayer
    readonly asUsage: typeof import('@aonida/modules/media/dashboard/media/media-preview.js').asUsage
    readonly defaultUsage: typeof import('@aonida/modules/media/dashboard/media/media-usage.js').defaultUsage
  }
  readonly 'taxonomy': {
    readonly HierarchyScope: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-organizer.js').HierarchyScope
    readonly HierarchySettings: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-settings.js').HierarchySettings
    readonly HierarchyTree: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-components.js').HierarchyTree
    readonly TreePicker: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-components.js').TreePicker
    readonly isHierarchyDescendant: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-projection.js').isHierarchyDescendant
    readonly placeHierarchyNode: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-projection.js').placeHierarchyNode
    readonly useCollectionHierarchy: typeof import('@aonida/modules/taxonomy/dashboard/hierarchy-organizer.js').useCollectionHierarchy
  }
  readonly 'comments': {
    readonly commentAnchorKey: typeof import('@aonida/modules/browser').commentAnchorKey
    readonly CommentsDrawer: typeof import('@aonida/modules/comments/dashboard/comments/comments-drawer.js').CommentsDrawer
    readonly commentQueryKey: typeof import('@aonida/modules/comments/dashboard/comments/comments-drawer.js').commentQueryKey
    readonly documentCommentTarget: typeof import('@aonida/modules/comments/dashboard/comments/comments-drawer.js').documentCommentTarget
    readonly parseCommentLink: typeof import('@aonida/modules/comments/dashboard/comments/comments-drawer.js').parseCommentLink
  }
  readonly 'localization': {
    readonly TranslateDocumentControl: typeof import('@aonida/modules/localization/dashboard/translation/translation-dialog.js').TranslateDocumentControl
  }
  readonly 'content-transfer': {
    readonly ContentTransferDrawer: typeof import('@aonida/modules/content-transfer/dashboard/content-transfer-drawer.js').ContentTransferDrawer
  }
}

export function useOptionalModelContributions<Owner extends keyof DashboardModelContributions>(owner: Owner): DashboardModelContributions[Owner] | undefined {
  return useDashboardExtensions().find(extension => extension.modelContributions?.[owner])?.modelContributions?.[owner]
}

export function useModelContributions<Owner extends keyof DashboardModelContributions>(owner: Owner): DashboardModelContributions[Owner] {
  const contribution = useOptionalModelContributions(owner)
  if (!contribution) throw new Error(`The Dashboard requires the "${owner}" model contribution.`)
  return contribution
}
