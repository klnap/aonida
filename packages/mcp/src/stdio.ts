import process from 'node:process'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import type { McpServer } from '@modelcontextprotocol/server'
import { createManagementMcpServer } from './index.js'
import { managementCredential, request } from './management-client.js'

/**
 * Local MCP server: a thin stdio client of the running application’s Management API.
 * It opens no database, starts no HTTP server and imports no application runtime. The target is fixed at startup.
 * stdout carries protocol messages only; everything else goes to stderr. The semantic tools are shared with the
 * authenticated Remote MCP endpoint (`aonida/mcp`); only the credential and transport differ.
 */
export interface McpOptions {
  readonly target: URL
  /** Registers the tools that change application state. The Management API still enforces its own mutation switch. */
  readonly allowWrites: boolean
  /** Registers translation, which sends content to the configured provider and may incur cost. */
  readonly allowTranslation: boolean
}

export function buildMcpServer(options: McpOptions): McpServer {
  return createManagementMcpServer({
    allowWrites: options.allowWrites,
    allowTranslation: options.allowTranslation,
    call: (method, path, body, signal) => request(options.target, method, path, body, signal) as never,
  })
}

export async function serveMcp(options: McpOptions): Promise<void> {
  const handle = serveStdio(() => buildMcpServer(options), { onerror: () => process.stderr.write('aonida mcp: protocol or transport error. Check the client connection.\n') })
  if (!managementCredential()) process.stderr.write('aonida mcp: AONIDA_API_KEY is not set; protected tools will be answered 401 by the application.\n')
  process.stderr.write(`aonida mcp: serving ${options.target.origin} (writes ${options.allowWrites ? 'enabled' : 'disabled'}, translation ${options.allowTranslation ? 'enabled' : 'disabled'})\n`)
  await new Promise<void>(resolve => {
    const stop = () => resolve()
    process.stdin.once('end', stop)
    process.stdin.once('close', stop)
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  await handle.close()
}
