import { Module } from '../models/types.js'
import { securityComposition } from '@aonida/modules/auth'

export const security: ReturnType<typeof securityComposition> = securityComposition(Module)
