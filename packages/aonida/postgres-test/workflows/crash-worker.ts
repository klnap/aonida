import { checkpoint, login, open, reserve, type Config } from './checkpoint.ts'

// Only the parent test supplies these short-lived fixture credentials, via IPC.
process.once('message', async (message: {
  config: Config; email: string; password: string; phase: 'before' | 'after'
}) => {
  const { config, email, password, phase } = message
  if (!/^aonida_test_[a-f0-9]{32}$/.test(new URL(config.url).pathname.slice(1))) throw new Error('Expected disposable database')
  const host = await open(config)
  const actor = await login(host, email, password)
  const pause = async () => {
    process.send!(phase)
    await new Promise<never>(() => {})
  }
  await checkpoint(host, actor, phase, reserve, { title: phase }, {
    prepare: receipt => receipt, ...(phase === 'before' && { beforeCommit: pause }),
  })
  await pause()
})
