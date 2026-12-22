import { Module } from '../models/types.js'
import { securityComposition } from '../../../modules/auth/security.js'

export const security: ReturnType<typeof securityComposition> = securityComposition(Module)
