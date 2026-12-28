import { expect, test } from 'vite-plus/test'
import { migrate } from '../src/database/postgres/migrations.js'
import { playgroundMigrations, withDatabase } from '../../../tooling/testing/postgres/support.js'
import { createAuthentication } from '../../modules/auth/authentication.js'

test('historical grants and consents remain stored but cannot authorize delegated work', async () => {
  await withDatabase(async (databaseUrl, sql) => {
    await migrate({ url: databaseUrl, folder: playgroundMigrations })
    await sql`INSERT INTO public."user" (id,name,email,"emailVerified") VALUES ('owner','Owner','owner@example.test',true)`
    await sql`INSERT INTO public.cms_administrators (user_id,origin) VALUES ('owner','first-administrator')`
    await sql`INSERT INTO public.cms_users (user_id,first_name,last_name) VALUES ('owner','Owner','Example')`
    await sql`INSERT INTO public."oauthClient" (id,"clientId",name,"redirectUris","createdAt") VALUES ('client','reader','Reader','["https://app.example.test/return"]'::jsonb,now())`
    await sql`INSERT INTO public."oauthConsent" (id,"clientId","userId",scopes,"createdAt","updatedAt") VALUES ('consent','reader','owner','["documents:read"]'::jsonb,now(),now())`
    await sql`INSERT INTO public.mcp_grant ("clientId","userId",permissions,models,locales) VALUES ('reader','owner','["documents:read"]','"*"', '"*"')`
    const baseURL = 'https://editor.example.test'
    const auth = createAuthentication({
      baseURL, databaseUrl, production: true, secret: crypto.randomUUID(), trustedOrigins: [baseURL], logger: () => {},
    })
    try {
      expect(await auth.currentActor({
        type: 'delegated', id: 'application:reader', clientId: 'reader', grantedBy: 'user:owner',
        access: { permissions: ['documents:read'], models: '*', locales: '*' },
      })).toBeUndefined()
      expect(await auth.status()).toMatchObject({ schema: 'available' })
      expect(await sql`SELECT 1 FROM public.mcp_grant`).toHaveLength(1)
    } finally { await auth.close() }
  })
}, 30000)
