import { join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../../..')
const playground = resolve(import.meta.dir, '..')
const environment = { PATH: process.env.PATH, CI: '1', TMPDIR: process.env.TMPDIR, NX_DAEMON: 'false' }
const prepared = performance.now()

async function run(args: string[], cwd: string, env: typeof process.env, direct = false) {
  const command = direct ? [process.execPath, '--no-env-file', ...args] : [process.execPath, 'run', '--no-env-file', ...args]
  const child = Bun.spawn(command, { cwd, env, stdout: 'inherit', stderr: 'inherit' })
  if (await child.exited !== 0) throw new Error('The task preview failed during ' + args[0] + '.')
}

if (!process.env.AONIDA_PLAYGROUND_PREVIEW) throw new Error('Use tooling/testing/playground-preview.mjs to verify a task revision.')
await run(['build:packages'], root, environment)
await run([join(root, 'packages/aonida/dist/packages/aonida/src/cli.js'), 'build'], playground, environment, true)
console.log(JSON.stringify({ previewPreparedMs: Math.round(performance.now() - prepared) }))
await run([join(import.meta.dir, 'dashboard-regression.ts'), '--editorial'], playground, process.env)
