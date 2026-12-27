import { Module } from '../models/types.js'
import { inboxNotifications } from '../../../modules/notifications/builtins.js'
import { authModule } from '../../../modules/auth/index.js'

// Only the composition root selects the always-on declarations.
export const nativeModules: readonly Module[] = Object.freeze([
  authModule,
  inboxNotifications(Module),
])
