import type { Module } from 'aonida/models/types'

export const reviewsModule = {
  name: 'reviews' as const,
  migrations: new URL('./postgres/migrations/', import.meta.url),
  permissions: { administer: 'Manage review definitions', participate: 'Participate in reviews' },
} satisfies Module
