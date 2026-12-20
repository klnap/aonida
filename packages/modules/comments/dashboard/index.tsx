import { commentAnchorKey } from '../types.js'
import { CommentsDrawer } from './comments/comments-drawer.js'
import { commentQueryKey } from './comments/comments-drawer.js'
import { documentCommentTarget } from './comments/comments-drawer.js'
import { parseCommentLink } from './comments/comments-drawer.js'
import { DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'

export default DashboardExtension({
  id: 'comments',
  modelContributions: { 'comments': { commentAnchorKey, CommentsDrawer, commentQueryKey, documentCommentTarget, parseCommentLink } },
})
