import { z } from 'zod'
import { Job } from '../../src/index.js'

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
