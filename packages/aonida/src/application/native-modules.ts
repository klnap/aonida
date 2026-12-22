import { Module } from '../models/types.js'
import { inboxNotifications } from '../../../modules/notifications/builtins.js'
import { security } from './security.js'

// Only the composition root selects the always-on declarations.
export const nativeModules: readonly Module[] = Object.freeze([
  security.auth.declaration,
  security.rbac.declaration,
  inboxNotifications(Module),
])
