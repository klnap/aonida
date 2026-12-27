import { isBuiltin } from 'node:module'
import { createServer as createHttpServer } from 'node:http'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer } from 'vite'
import type { InlineConfig, PluginOption } from 'vite'
import { dashboardRedirect } from './dashboard-redirect.js'
import { createDashboardOverlay } from './vite-overlay.js'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { AppConfig } from './config.js'

function developmentOverlay(): PluginOption {
  return [
    createDashboardOverlay(),
    {
      name: 'dashboard:overlay-base',
      transformIndexHtml: {
        order: 'post',
        handler(html, { server }) {
          if (!server || !html.includes('window.__visulima_overlay__')) return html
          const { base, root } = server.config
          // Visulima 2.0.42 assumes a root base in its client import and stack resolver.
          return html
            .replace("import { createHotContext } from '/@vite/client';", `import { createHotContext } from '${base}@vite/client';`)
            .replace('async function sendError(error, loc) {', `const dashboardSource = value => value
              ?.replaceAll(location.origin + ${JSON.stringify(base + '@fs/')}, '/')
              .replaceAll(location.origin + ${JSON.stringify(base)}, ${JSON.stringify(root + '/')});
            async function sendError(error, loc) {`)
            .replace('stack: error.stack,', 'stack: dashboardSource(error.stack),')
            .replace('file: loc?.filename || null,', 'file: dashboardSource(loc?.filename) || null,')
        },
      },
    },
  ]
}

const sensitiveFiles = /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.(?:key|pem|pfx|p12))$|\/(?:\.aonida|\.tbd)\/build(?:-[^/]+)?\//
const serverFiles = /(?:^|\/)(?:(?:aonida|cms)\.config\.[cm]?[jt]s|[^/]+\.server\.[cm]?[jt]sx?)$/
// The pure Zod field-rule validator is deliberately shared by server validation and Dashboard clipboard handling.
const browserEntries = /^(?:dashboard\/(?:modules\/[a-z-]+|i18n|assets\/content-icons\.js|(?:api|components|extensions|hooks|i18n|layouts|models|navigation|playground|workspace)\/(?:[\w-]+\/)*[\w-]+\.js)|contracts\/dashboard|models\/(?:identity|i18n|exact-number|measurement|kebab-case|validation)|errors|icons|dashboard(?:\.css|-contract)?|browser|media(?:\/react|\/image-processing)?|rich-text(?:\/react|\/toc)?|sdk|ui(?:\/react)?)$/

function browserBoundary(root: string): PluginOption {
  return {
    name: 'aonida:dashboard-browser-boundary',
    enforce: 'pre',
    async resolveId(source, importer) {
      const specifier = source.split('?')[0]!
      if (importer && !importer.includes('/node_modules/') && /\.(?:rules|shared)\.[cm]?[jt]s$/.test(importer.split('?')[0]!)) {
        if (source === 'zod' || source === 'zod/v4') return
        if (!/^\.\.?\/[\w./-]+\.shared\.[jt]s$/.test(source))
          this.error('Public model rules may only import Zod or local *.shared.ts helpers.')
        const result = await this.resolve(source, importer, { skipSelf: true })
        if (!result || result.external || !/\.shared\.[jt]s$/.test(result.id))
          this.error('Expected a browser-safe shared module.')
        await browserPath(root, root, result.id, 'shared helper')
        if (!/\.shared\.[jt]s$/.test(await realpath(result.id))) this.error('Invalid shared helper target.')
        return result
      }
      if (isBuiltin(specifier) || specifier.startsWith('bun:') || /^@aonida\/(?:runtime\/postgres|http|cli|mcp)(?:\/|$)/.test(specifier) ||
        /^aonida(?:\/|$)/.test(specifier) &&
        !browserEntries.test(specifier.replace(/^aonida\/?/, ''))) {
        this.error(`Server package ${specifier} cannot be imported by the Dashboard${importer ? ` (imported from ${relative(process.cwd(), importer)})` : ''}.`)
      }
    },
    load(id) {
      const filename = id.split('?')[0]!.replaceAll('\\', '/')
      if (serverFiles.test(filename) || sensitiveFiles.test(filename)) {
        this.error('Server-only modules cannot be imported by the Dashboard.')
      }
    },
  }
}

async function browserPath(root: string, host: string, path: string, key: string): Promise<string> {
  const file = await realpath(resolve(root, path)).catch(() => undefined)
  const fromProject = file && relative(await realpath(root), file)
  if (!file || !fromProject || fromProject === '..' || fromProject.startsWith(`..${sep}`) || isAbsolute(fromProject) || !await Bun.file(file).exists()) {
    throw new Error(`${key} must point to an existing file inside the application.`)
  }
  const specifier = relative(host, resolve(root, path)).split(sep).join('/')
  return specifier.startsWith('.') ? specifier : `./${specifier}`
}

const nativeModules = ['content', 'auth', 'taxonomy', 'media', 'localization', 'jobs', 'notifications', 'comments', 'content-transfer']
const moduleDashboardDirectories = [...nativeModules, 'ordering', 'redirects']

async function dashboardConfig(project: AppConfig, root: string, sourceDirectory?: string): Promise<InlineConfig> {
  const host = resolve(root, sourceDirectory ? '.aonida/dashboard-source' : '.aonida/dashboard')
  const browserEntry = project.dashboard?.entry
  const nativeImports = nativeModules.map((id, index) =>
    `import native${index} from 'aonida/dashboard/modules/${id}'`).join('\n')
  const nativeExtensions = nativeModules.map((_, index) => `native${index}`).join(', ')
  const dependencies = Object.fromEntries((project.modules ?? []).filter(item => item.enabled !== false).map(item =>
    [item.name, [...(item.modules?.required ?? []), ...(item.modules?.optional ?? [])]]))
  // The host imports public callbacks, never the model entry or its server graph.
  const imports: string[] = []
  const bindings: string[] = []
  const models = [...project.models, ...(project.modules ?? []).flatMap(module =>
    module.enabled === false ? [] : module.models ?? [])]
  for (const { id } of models) {
    if (!/^[a-zA-Z][\w-]*$/.test(id)) continue
    const paths = [`models/${id}.rules.ts`, `src/models/${id}.rules.ts`]
    let found = false
    for (const path of paths) {
      if (!await Bun.file(resolve(root, path)).exists()) continue
      if (found) throw new Error('Duplicate public rule module for ' + id)
      found = true
      const entry = await browserPath(root, host, path, 'model rules')
      if (!/\.rules\.ts$/.test(await realpath(resolve(root, path)))) throw new Error('Invalid public rule module.')
      const name = 'modelRules' + imports.length
      imports.push(`import ${name} from ${JSON.stringify(entry)}`)
      bindings.push(`${JSON.stringify(id)}: ${name}`)
    }
  }
  const stylesheet = project.dashboard?.styles
  const extension = browserEntry
    ? `import config from ${JSON.stringify(await browserPath(root, host, browserEntry, 'dashboard.entry'))}\n`
    : 'const config = {}\n'
  const css = stylesheet ? await browserPath(root, host, stylesheet, 'dashboard.styles') : 'aonida/dashboard.css'
  const favicon = project.dashboard?.favicon
  const icon = favicon
    ? resolve(host, await browserPath(root, host, favicon, 'dashboard.favicon'))
    : new URL(import.meta.resolve('aonida/dashboard/favicon.svg'))
  const iconExtension = extname(favicon ?? 'favicon.svg').toLowerCase()
  if (!['.svg', '.png', '.ico'].includes(iconExtension)) {
    throw new Error('dashboard.favicon must be an SVG, PNG or ICO file.')
  }
  const iconName = `favicon${iconExtension}`
  const html = await readFile(new URL('./dashboard.html', import.meta.url), 'utf8')
  await mkdir(host, { recursive: true })
  await Promise.all([
    writeFile(resolve(host, iconName), await readFile(icon)),
    writeFile(resolve(host, 'index.html'), html.replace('__AONIDA_FAVICON__', `./${iconName}`)),
    writeFile(resolve(host, 'main.js'), `import { diagnosticsDashboardPage, mountDashboard } from 'aonida/dashboard'
import ${JSON.stringify(css)}
${nativeImports}
${imports.join('\n')}
${extension}
mountDashboard(document.getElementById('root'), { ...config, pages: [diagnosticsDashboardPage, ...(config.pages ?? [])] }, [${nativeExtensions}], ${JSON.stringify(dependencies)}, { ${bindings.join(', ')} })
`),
  ])
  return {
    configFile: false,
    envDir: false,
    envPrefix: ['PUBLIC_', 'TBD_PUBLIC_'],
    publicDir: false,
    // Let Vite resolve the packaged Dashboard’s SVG asset glob before serving it.
    optimizeDeps: {
      exclude: ['aonida/dashboard'],
      // The published React Dashboard imports react-i18next, whose CJS shim must be converted to browser ESM.
      // The maintainer source alias can mask this package-consumer failure because it has a different dep graph.
      include: [
        '@base-ui/react',
        '@base-ui/utils/store',
        'react-i18next',
        // Keep the host FormProvider and lazily loaded Rich Text editor on one context.
        '@tanstack/react-form',
        'react-dom/client',
        '@tanstack/react-query',
        '@tanstack/react-router',
        'i18next',
        'react-markdown',
        'use-sync-external-store/shim',
        'use-sync-external-store/shim/with-selector',
      ],
    },
    root: host,
    base: '/dashboard/',
    plugins: [browserBoundary(root), react(), stylesheet || sourceDirectory ? tailwindcss() : false],
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: sourceDirectory ? [
        { find: /^aonida\/ui(?:\/react)?$/, replacement: resolve(sourceDirectory, '../ui.ts') },
        { find: /^aonida\/icons$/, replacement: resolve(sourceDirectory, '../icons.ts') },
        { find: 'aonida/dashboard.css', replacement: resolve(sourceDirectory, 'styles/styles.css') },
        { find: /^aonida\/dashboard$/, replacement: resolve(sourceDirectory, 'index.ts') },
        { find: 'aonida/dashboard/assets/content-icons.js', replacement: resolve(sourceDirectory, 'assets/content-icons.ts') },
        { find: /^aonida\/dashboard\/i18n$/, replacement: resolve(sourceDirectory, 'i18n/index.ts') },
        { find: /^aonida\/dashboard\/modules\/([a-z-]+)$/, replacement: resolve(sourceDirectory, '../../../modules/$1/dashboard/index.tsx') },
        { find: /^aonida\/dashboard\/((?:api|components|extensions|hooks|i18n|layouts|models|navigation|playground|workspace)\/(?:[\w-]+\/)*[\w.-]+\.js)$/, replacement: resolve(sourceDirectory, '$1') },
        { find: /^@aonida\/modules\/([a-z-]+)\/dashboard\/((?:[\w-]+\/)*[\w.-]+\.js)$/, replacement: resolve(sourceDirectory, '../../../modules/$1/dashboard/$2') },
      ] : [],
    },
  }
}

export async function buildDashboard(project: AppConfig, root: string, outDir: string): Promise<void> {
  const config = await dashboardConfig(project, root)
  await build({ ...config, mode: 'production', build: { outDir, assetsDir: '_assets', emptyOutDir: true } })
}

export async function developDashboard(project: AppConfig, root: string, port: number, api: URL) {
  // The maintainer checkout can serve the Dashboard and its module views from source.
  const workspaceSource = fileURLToPath(new URL('../../../../../src/dashboard', import.meta.url))
  const sourceDirectory = await Bun.file(resolve(workspaceSource, 'index.ts')).exists() ? workspaceSource : undefined
  const config = await dashboardConfig(project, root, sourceDirectory)
  const proxy = { target: api.origin, changeOrigin: false }
  const proxyPaths = ['/api', '/health', '/.well-known']
  if (project.remoteMcp) proxyPaths.push(new URL(project.remoteMcp.resource).pathname)
  // The CLI owns shutdown for both servers. Vite middleware mode leaves process signals with the caller.
  const http = createHttpServer()
  const server = await createServer({
    ...config,
    plugins: [...(Array.isArray(config.plugins) ? config.plugins : [config.plugins]), developmentOverlay()],
    mode: 'development',
    server: {
      middlewareMode: { server: http },
      hmr: { server: http },
      fs: {
        allow: sourceDirectory ? [root, sourceDirectory, ...moduleDashboardDirectories.map(id => resolve(sourceDirectory, '../../../modules', id, 'dashboard'))] : [root],
        deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
          '**/*.server.*', '**/app.config.*', '**/{.aonida,.tbd}/{build,build-*}/**'],
      },
      proxy: Object.fromEntries(proxyPaths.map(path => [path, proxy])),
    },
  })
  http.on('request', (request, response) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const match = /^(\/[^?]*)(\?.*)?$/.exec(request.url ?? '')
      const redirect = match?.[1] && dashboardRedirect(match[1], match[2] ?? '')
      if (redirect) {
        response.writeHead(redirect.status, { Location: redirect.location }).end()
        return
      }
    }
    server.middlewares(request, response, () => response.writeHead(404).end())
  })
  try {
    await new Promise<void>((ready, reject) => {
      http.once('error', reject)
      http.listen(port, '127.0.0.1', () => {
        http.off('error', reject)
        ready()
      })
    })
    return {
      async close() {
        const closed = new Promise<void>((done, reject) => http.close(error => error ? reject(error) : done()))
        http.closeAllConnections()
        await Promise.all([closed, server.close()])
      },
    }
  } catch (error) {
    await server.close()
    throw error
  }
}
