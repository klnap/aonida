import { HierarchyScope } from './hierarchy-organizer.js'
import { HierarchySettings } from './hierarchy-settings.js'
import { HierarchyTree } from './hierarchy-components.js'
import { TreePicker } from './hierarchy-components.js'
import { isHierarchyDescendant } from './hierarchy-projection.js'
import { placeHierarchyNode } from './hierarchy-projection.js'
import { useCollectionHierarchy } from './hierarchy-organizer.js'
import { defineDashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { OrganizeRoute } from './hierarchy-organizer.js'



export default defineDashboardExtension({
  id: 'taxonomy',
  modelContributions: { 'taxonomy': { HierarchyScope, HierarchySettings, HierarchyTree, TreePicker, isHierarchyDescendant, placeHierarchyNode, useCollectionHierarchy } },
  views: { OrganizeRoute },
})
