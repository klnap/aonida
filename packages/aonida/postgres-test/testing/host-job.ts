import { z } from 'zod'
import { Job, Operation } from '../../src/index.js'

export function hostJob(receipts: string[]) {
  return Job({
    name: 'host.deliver',
    input: z.object({ message: z.string() }),
    async run({ input }) {
      receipts.push(input.message)
      return null
    },
  })
}

export const requestIdentity = Operation.query({
  input: z.object({}),
  access: { permission: 'documents:read' },
  run: ({ ctx }) => ({ email: ctx.user?.email, locale: ctx.locale ?? null }),
})
