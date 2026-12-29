import type { Module } from 'aonida/models/types'

export const editorialModule = {
  name: 'editorial',
  migrations: new URL('./postgres/migrations/', import.meta.url),
  permissions: { administer: 'Manage review definitions', participate: 'Participate in reviews' },
} satisfies Module
