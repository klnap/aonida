import { createEnv } from '@t3-oss/env-core'
import { z } from 'zod'

export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url().refine(value => {
      if (!URL.canParse(value)) return false
      const protocol = new URL(value).protocol
      return protocol === 'postgres:' || protocol === 'postgresql:'
    }, 'Expected a PostgreSQL connection URL').optional(),
    AONIDA_AUTH_SECRET: z.string().min(32).optional(),
    AONIDA_SETUP_TOKEN: z.string().regex(/^[A-Za-z0-9_-]{43,}$/, 'Expected at least 32 random bytes encoded as base64url').optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
})
