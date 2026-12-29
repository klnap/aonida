import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect, test } from 'vite-plus/test'
import { createAuthentication } from '../../packages/modules/auth/authentication.js'
import { Config } from '../../packages/aonida/src/application/config.js'
import { startApp } from '../../packages/aonida/src/application/index.js'
import { compileAppSchema } from '../../packages/aonida/src/application/app-services.js'
import { compilePostgresSchema } from '../../packages/aonida/src/database/postgres/schema.js'
import { diffSchema, migrate } from '../../packages/aonida/src/database/postgres/migrations.js'
import { Model, text } from '../../packages/aonida/src/models/declarations.js'
import {
  aonidaRepositoryRoot,
  playgroundMigrations,
  withDatabase,
} from '../../tooling/testing/postgres/support.js'

const mcpProtocol = '2025-03-26'

test('packed local MCP CLI uses the running Management API and preserves scoped read access', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aonida-installed-mcp-'))
  let application: Awaited<ReturnType<typeof startApp>> | undefined
  let auth: ReturnType<typeof createAuthentication> | undefined
  let child: ReturnType<typeof spawn> | undefined

  try {
    await withDatabase(async (url, sql) => {
      try {
        await migrate({ url, folder: playgroundMigrations })
        const models = [Model({
          name: 'mcpArticles',
          localization: 'none',
          schema: { title: text({ required: false }), slug: text({ required: false }) },
        })]
        const compiled = compileAppSchema({ models })
        const plan = await diffSchema({ url, schema: compilePostgresSchema(compiled) })
        await sql.begin(async tx => {
          for (const statement of plan) await tx.unsafe(statement)
        })

        const port = await availablePort()
        const origin = `http://127.0.0.1:${port}`
        const secret = randomBytes(32).toString('base64url')
        auth = createAuthentication({
          databaseUrl: url,
          baseURL: origin,
          trustedOrigins: [origin],
          secret,
          production: false,
          logger: () => {},
        })
        const email = `installed-mcp-${randomUUID()}@fixture.invalid`
        await auth.provisionSuperAdmin({
          name: 'Installed MCP Fixture',
          email,
          password: randomBytes(32).toString('base64url'),
        })
        const [owner] = await sql`SELECT id FROM public."user" WHERE email = ${email}`
        if (typeof owner?.id !== 'string') throw new Error('Disposable test identity was not created.')
        const credential = await auth.createCredential(owner.id, {
          kind: 'secret',
          name: 'installed MCP read',
          expiresInDays: 1,
          permissions: ['documents:read', 'content:read', 'content:draft'],
          models: ['mcpArticles'],
          locales: '*',
          fieldGrants: [{ model: 'mcpArticles', fields: [
            { path: 'title', read: true, write: false },
            { path: 'slug', read: true, write: false },
          ] }],
        })

        const config = Config({
          models,
          database: { url, migrations: playgroundMigrations },
          authentication: { secret, baseURL: origin, trustedOrigins: [origin] },
          administration: { readOnly: true },
        })
        const runningApp = await startApp(config, { root: aonidaRepositoryRoot, production: false, port })
        application = runningApp
        await installPackedConsumer(temp)
        const installedPackage = await realpath(join(temp, 'node_modules/aonida'))
        const cli = await realpath(join(temp, 'node_modules/.bin/aonida'))
        expect(cli.startsWith(installedPackage + '/')).toBe(true)
        expect(installedPackage.startsWith(resolve(temp) + '/')).toBe(true)

        const env = {
          PATH: process.env.PATH,
          AONIDA_URL: runningApp.url.origin,
          AONIDA_API_KEY: credential.secret,
        }
        const mcpProcess = spawn('bun', ['run', 'aonida', 'management', 'mcp'], {
          cwd: temp,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        child = mcpProcess
        let responses = 0
        let stderr = ''
        let protocolFailure: Error | undefined
        const pending = new Map<number, (message: RpcMessage) => void>()
        const lines = createInterface({ input: mcpProcess.stdout })
        lines.on('line', line => {
          try {
            if (line.includes(credential.secret)) throw new Error('Credential in protocol stream.')
            const message = JSON.parse(line) as RpcMessage
            if (message.jsonrpc !== '2.0' || (!('method' in message) && !('result' in message) && !('error' in message))) {
              throw new Error('Invalid protocol envelope.')
            }
            if (typeof message.id === 'number') pending.get(message.id)?.(message)
          } catch {
            protocolFailure = new Error('MCP stdout contained a non-protocol line.')
          }
          responses++
        })
        mcpProcess.stderr.on('data', chunk => { stderr += String(chunk) })
        let requestId = 0
        const rpc = (method: string, params: Record<string, unknown> = {}) => {
          const id = ++requestId
          return new Promise<RpcMessage>((resolveMessage, reject) => {
            const timer = setTimeout(() => {
              pending.delete(id)
              reject(new Error('Installed MCP process did not answer the protocol request.'))
            }, 15_000)
            pending.set(id, message => {
              clearTimeout(timer)
              pending.delete(id)
              resolveMessage(message)
            })
            mcpProcess.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
          })
        }

        const initialized = await rpc('initialize', {
          protocolVersion: mcpProtocol,
          capabilities: {},
          clientInfo: { name: 'aonida-installed-mcp-test', version: '1' },
        })
        expect(initialized.result?.protocolVersion).toBe(mcpProtocol)
        mcpProcess.stdin.write(JSON.stringify({
          jsonrpc: '2.0', method: 'notifications/initialized', params: {},
        }) + '\n')
        const listed = await rpc('tools/list')
        const tools = listed.result?.tools
        if (!Array.isArray(tools)) throw new Error('Installed MCP did not return tool discovery.')
        const names = tools.map(tool => (tool as { name?: unknown }).name)
        expect(names).toContain('aonida_list_documents')
        expect(names).toContain('aonida_get_project')

        const allowedArgs = { model: 'mcpArticles', fields: ['title', 'slug'] }
        const allowed = await rpc('tools/call', {
          name: 'aonida_list_documents', arguments: allowedArgs,
        })
        const httpAllowed = await managementGet(
          runningApp.url.origin,
          credential.secret,
          '/api/admin/management/v1/models/mcpArticles/documents?fields=title%2Cslug',
        )
        expect(httpAllowed.status).toBe(200)
        expect(allowed.result?.isError).not.toBe(true)
        if (JSON.stringify(httpAllowed.body).includes(credential.secret)) throw new Error('Credential in HTTP response.')
        expect(allowed.result?.structuredContent).toEqual(httpAllowed.body)

        const denied = await rpc('tools/call', {
          name: 'aonida_get_project', arguments: {},
        })
        const httpDenied = await managementGet(
          runningApp.url.origin,
          credential.secret,
          '/api/admin/management/v1/project',
        )
        expect(httpDenied.status).toBe(403)
        expect(httpDenied.body.error?.code).toBe('FORBIDDEN')
        expect(denied.result?.isError).toBe(true)
        expect(denied.result?.structuredContent?.error?.code).toBe('FORBIDDEN')

        mcpProcess.stdin.end()
        await waitForExit(mcpProcess, 2_000)
        expect(mcpProcess.exitCode).toBe(0)
        if (stderr.includes(credential.secret)) {
          throw new Error('Installed CLI exposed a fixture credential.')
        }
        expect(protocolFailure).toBeUndefined()
        expect(responses).toBeGreaterThanOrEqual(4)
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.stdin?.end()
          await waitForExit(child, 2_000)
          child = undefined
        }
        const closingApp = application
        const closingAuth = auth
        application = undefined
        auth = undefined
        await Promise.all([closingApp?.close(), closingAuth?.close()])
      }
    })
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.stdin?.end()
      await waitForExit(child, 2_000)
    }
    await application?.close()
    await auth?.close()
    await rm(temp, { recursive: true, force: true })
  }
}, 240_000)

interface RpcMessage {
  readonly jsonrpc: string
  readonly id?: number
  readonly result?: {
    readonly protocolVersion?: string
    readonly tools?: readonly unknown[]
    readonly isError?: boolean
    readonly structuredContent?: { readonly error?: { readonly code?: string } }
  }
  readonly error?: { readonly code?: number }
}

async function availablePort(): Promise<number> {
  const listener = createServer()
  await new Promise<void>((ready, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', () => ready())
  })
  const address = listener.address()
  if (!address || typeof address === 'string') throw new Error('Could not allocate a disposable API port.')
  const port = address.port
  await new Promise<void>((ready, reject) => listener.close(error => error ? reject(error) : ready()))
  return port
}

async function installPackedConsumer(temp: string): Promise<void> {
  const archive = join(temp, 'aonida.tgz')
  const workspace = join(aonidaRepositoryRoot, 'packages/aonida')
  execFileSync('bun', ['pm', 'pack', '--ignore-scripts', '--filename', archive], {
    cwd: workspace, stdio: 'pipe', timeout: 30_000,
  })
  await writeFile(join(temp, 'package.json'), JSON.stringify({
    name: 'installed-mcp-consumer', private: true, type: 'module',
    dependencies: { aonida: 'file:./aonida.tgz' },
  }))
  execFileSync('bun', ['install', '--ignore-scripts', '--no-progress'], {
    cwd: temp, stdio: 'pipe', timeout: 90_000, env: { PATH: process.env.PATH, HOME: temp },
  })
  const installed = JSON.parse(await readFile(join(temp, 'node_modules/aonida/package.json'), 'utf8'))
  const source = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8'))
  expect(installed.name).toBe('aonida')
  expect(installed.version).toBe(source.version)
}

async function managementGet(origin: string, key: string, path: string): Promise<{
  readonly status: number
  readonly body: { readonly error?: { readonly code?: string } }
}> {
  const response = await fetch(new URL(path, origin), { headers: { 'x-api-key': key } })
  const body = await response.json() as { readonly error?: { readonly code?: string } }
  return { status: response.status, body }
}

async function waitForExit(child: ReturnType<typeof spawn>, timeout: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  const wait = () => new Promise<boolean>(resolveWait => {
    const timer = setTimeout(() => resolveWait(false), timeout)
    child.once('exit', () => {
      clearTimeout(timer)
      resolveWait(true)
    })
  })
  if (await wait()) return
  child.kill('SIGTERM')
  if (child.exitCode !== null || child.signalCode !== null || await wait()) return
  child.kill('SIGKILL')
  await wait()
}
