import { describe, expect, test } from 'vite-plus/test'
import * as postgres from './index.js'

describe('PostgreSQL public boundary', () => {
  test('exposes the managed adapter and migrations without exposing pool or executor construction', () => {
    expect(postgres.postgres).toBeTypeOf('function')
    expect(postgres.migrate).toBeTypeOf('function')
    expect(postgres.createMigration).toBeTypeOf('function')
    expect(postgres.diffSchema).toBeTypeOf('function')
    expect(postgres).not.toHaveProperty('createOrm')
    expect(postgres).not.toHaveProperty('databaseOf')
    expect(postgres).not.toHaveProperty('sql')
  })
})
