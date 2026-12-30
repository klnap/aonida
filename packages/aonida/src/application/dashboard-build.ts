import { createServer as createHttpServer } from 'node:http'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer } from 'vite'
import type { InlineConfig, Plugin, PluginOption, ViteDevServer } from 'vite'
import { dashboardRedirect, developmentRoute } from './dashboard-redirect.js'
import { createDashboardOverlay } from './vite-overlay.js'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { AppConfig } from './config.js'
import { discoverFeatures, forbiddenDashboardImport, registeredModuleRoots, writeFeatureManifest, type FeatureDiscovery } from './feature-discovery.js'
import { resolveDashboardI18n } from '../models/i18n.js'
import { catalogDiagnostic, mergeDashboardDefaults, writeTranslationCatalogs } from './translation-catalogs.js'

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

export function dashboardTranslationHmr(project: AppConfig, root: string, features?: FeatureDiscovery): Plugin {
  let pending = Promise.resolve()
  const replacements = new Set<string>()
  const published = new Map<string, number>()
  let watcher: ViteDevServer['watcher'] | undefined
  let watcherListener: ((event: string, file: string) => void) | undefined
  let rawListener: ((event: string, path: string | undefined, details: { watchedPath?: string }) => Promise<void>) | undefined
  const owns = (graph: FeatureDiscovery, file: string) =>
    graph.resolved.some(entry => entry.channel === 'dashboard' && resolve(entry.file) === resolve(file))
  const reconcileReplacements = async (graph: FeatureDiscovery) => {
    const files = new Set(graph.resolved
      .filter(entry => entry.channel === 'dashboard')
      .map(entry => resolve(entry.file)))
    for (const file of replacements) {
      if (files.has(file)) continue
      replacements.delete(file)
      published.delete(file)
    }
    for (const file of files) {
      replacements.add(file)
      if (!published.has(file)) {
        const current = await stat(file).catch(() => undefined)
        if (current) published.set(file, current.ino)
      }
    }
  }
  const publishReplacement = async (file: string, server: ViteDevServer) => {
    if (!replacements.has(file)) return
    await pending
    const current = await stat(file).catch(() => undefined)
    if (!current || !replacements.has(file) || published.get(file) === current.ino) return
    published.set(file, current.ino)
    server.watcher.emit('change', file)
  }
  return {
    name: 'aonida:dashboard-translation-hmr',
    async configureServer(server) {
      if (!features) return
      const roots = await registeredModuleRoots(resolve(root, 'app.config.ts'))
      server.watcher.add(roots.map(owner => resolve(owner, 'dashboard/i18n')))
      watcher = server.watcher
      watcherListener = async (event, path) => {
        if (event !== 'add' && event !== 'change') return
        await publishReplacement(resolve(path), server)
      }
      server.watcher.on('all', watcherListener)
      rawListener = async (event, path, details) => {
        if (event !== 'rename' || !path || typeof details?.watchedPath !== 'string') return
        const file = resolve(details.watchedPath, path)
        await publishReplacement(file, server)
      }
      server.watcher.on('raw', rawListener)
      // A rapid rename can be coalesced with the preceding edit. Only reconcile
      // replacements of registered browser dictionaries, never temporary files.
      await reconcileReplacements(features)
    },
    closeBundle() {
      if (watcher && watcherListener) watcher.off('all', watcherListener)
      if (watcher && rawListener) watcher.off('raw', rawListener)
      watcher = undefined
      watcherListener = undefined
      rawListener = undefined
      replacements.clear()
      published.clear()
    },
    async hotUpdate({ file, server, type }) {
      const sourceFile = file.replaceAll('\\', '/').replace(/(?:\.tmp|\.bak)$/, '')
      if (this.environment.name !== 'client' || !features ||
          !/(?:^|\/)dashboard\/i18n\/[^/]+\.ts$/.test(sourceFile)) return
      // Atomic editor saves can report a temporary or backup path. Resolve it to the
      // registered translation and ignore intermediate paths before publishing.
      const refresh = pending.then(async () => {
        if (file.replaceAll('\\', '/') !== sourceFile) {
          try { await stat(sourceFile) }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw error
          }
        }
        const previous = features!
        const known = owns(previous, sourceFile)
        const next = known && type === 'update' ? previous
          : await discoverFeatures({ root, source: resolve(root, 'app.config.ts'), config: project })
        if (!known && !owns(next, sourceFile)) return
        const inode = replacements.has(resolve(sourceFile)) && owns(next, sourceFile) ? (await stat(sourceFile)).ino : undefined
        const defaults = await writeTranslationCatalogs(root, next)
        if (inode !== undefined && replacements.has(resolve(sourceFile))) published.set(resolve(sourceFile), inode)
        if (next !== previous) {
          await writeFeatureManifest(root, next.manifest)
          features = next
        }
        await reconcileReplacements(next)
        const modules = project.modules?.map(module => defaults[module.name]
          ? { ...module, dashboardTranslations: mergeDashboardDefaults(defaults[module.name]!, module.dashboardTranslations) }
          : module) ?? []
        server.ws.send({ type: 'custom', event: 'aonida:dashboard-translations', data: resolveDashboardI18n(project.dashboard?.i18n, modules) })
        return []
      })
      pending = refresh.then(() => undefined, () => undefined)
      return refresh.catch(error => {
        throw new Error(catalogDiagnostic(error) ?? 'Dashboard translations could not be updated.')
      })
    },
  }
}

const sensitiveFiles = /(?:^|\/)(?:\.env(?:\.[^/]+)?|[^/]+\.(?:key|pem|pfx|p12))$|\/(?:\.aonida|\.tbd)\/build(?:-[^/]+)?\//
const serverFiles = /(?:^|\/)(?:(?:aonida|app|cms)\.config\.[cm]?[jt]s|[^/]+\.server\.[cm]?[jt]sx?|\.aonida\/i18n-server\.[cm]?[jt]s)$|(?:^|\/)(?:services|notifications\/(?:emails|sms))(?:\/|$)/
const browserModuleSubpaths = /^(?:browser|content\/ui|media\/ui|content\/rich-text(?:\/react)?|media\/image-processing|(?:auth|comments|content|content-transfer|jobs|localization|media|notifications|ordering|redirects|taxonomy)\/dashboard\/(?:[\w-]+\/)*[\w-]+\.js)$/
// The pure Zod field-rule validator is deliberately shared by server validation and Dashboard clipboard handling.
const browserEntries = /^(?:dashboard\/(?:modules\/[a-z-]+|i18n|assets\/content-icons\.js|(?:api|components|extensions|hooks|i18n|layouts|models|navigation|playground|workspace)\/(?:[\w-]+\/)*[\w-]+\.js)|contracts\/dashboard|models\/(?:identity|i18n|exact-number|measurement|kebab-case|validation)|errors|i18n|icons|dashboard(?:\.css|-contract)?|browser|media(?:\/react|\/image-processing)?|rich-text(?:\/react|\/toc)?|sdk|ui(?:\/react)?)$/

export function dashboardImportIsServerOnly(path: string): boolean {
  const normalized = path.replaceAll('\\', '/')
  const moduleSubpath = /^@aonida\/modules(?:\/(.*))?$/.exec(normalized)
  if (moduleSubpath) return !moduleSubpath[1] || !browserModuleSubpaths.test(moduleSubpath[1])
  return serverFiles.test(normalized) || sensitiveFiles.test(normalized)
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

// Development also needs shared UI directories that do not register extensions.
const moduleDashboardDirectories = ['content', 'auth', 'taxonomy', 'media', 'localization', 'jobs', 'notifications', 'comments', 'content-transfer', 'ordering', 'redirects']

export function dashboardModules(features?: FeatureDiscovery) {
  const moduleEntries = (features?.resolved ?? []).filter(entry => entry.environment === 'browser' && entry.kind === 'dashboard' && entry.owner.startsWith('module:'))
  const featureImports = moduleEntries.map((entry, index) => `import feature${index} from ${JSON.stringify(entry.specifier ?? entry.file)}`).join('\n')
  const extensions = moduleEntries.map((_, index) => `feature${index}`).join(', ')
  return { featureImports, extensions, sources: moduleEntries.map(entry => entry.source) }
}

async function dashboardConfig(project: AppConfig, root: string, sourceDirectory?: string, features?: FeatureDiscovery, report?: (error: Error) => void): Promise<InlineConfig> {
  function browserBoundary(): PluginOption {
    const deny = (specifier: string, importer?: string) => {
      const error = forbiddenDashboardImport(specifier, importer)
      report?.(error)
      return error.message
    }
    return {
      name: 'aonida:dashboard-browser-boundary',
      enforce: 'pre',
      resolveId(source, importer) {
        const specifier = source.split('?')[0]!
        if (dashboardImportIsServerOnly(specifier) || /^@aonida\/(?:runtime\/postgres|http|cli|mcp)(?:\/|$)/.test(specifier) ||
          /^aonida(?:\/|$)/.test(specifier) &&
          !browserEntries.test(specifier.replace(/^aonida\/?/, ''))) {
          this.error(deny(specifier, importer))
        }
      },
      load(id) {
        const filename = id.split('?')[0]!.replaceAll('\\', '/')
        if (dashboardImportIsServerOnly(filename)) {
          this.error(deny(filename))
        }
      },
    }
  }

  const host = resolve(root, sourceDirectory ? '.aonida/dashboard-source' : '.aonida/dashboard')
  // Isolated installs can give extensions a different React context from the host provider.
  const translations = { find: /^react-i18next$/, replacement: fileURLToPath(import.meta.resolve('react-i18next')) }
  const browserEntry = project.dashboard?.entry
  const applicationEntry = features?.resolved.find(entry => entry.owner === 'application' && entry.kind === 'dashboard')
  const { featureImports, extensions, sources } = dashboardModules(features)
  const dependencies = Object.fromEntries((project.modules ?? []).filter(item => item.enabled !== false).map(item =>
    [item.name, [...(item.modules?.required ?? []), ...(item.modules?.optional ?? [])]]))
  const stylesheet = project.dashboard?.styles
  const extension = browserEntry
    ? `import config from ${JSON.stringify(await browserPath(root, host, browserEntry, 'dashboard.entry'))}\n`
    : applicationEntry ? `import config from ${JSON.stringify(applicationEntry.file)}\n` : 'const config = {}\n'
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
  const iconContent = await readFile(icon)
  await mkdir(host, { recursive: true })
  await Promise.all([
    writeFile(resolve(host, iconName), iconContent),
    writeFile(resolve(host, 'index.html'), html.replace('__AONIDA_FAVICON__', `./${iconName}`).replace('__AONIDA_API_PATH__', () => JSON.stringify(project.api?.path ?? '/api').replaceAll('<', '\\u003c'))),
    writeFile(resolve(host, 'main.js'), `import { diagnosticsDashboardPage, mountDashboard } from 'aonida/dashboard'
import ${JSON.stringify(css)}
${featureImports}
${extension}
const contributions = [${extensions}]
const sources = ${JSON.stringify(sources)}
const owners = new Map()
for (const [index, contribution] of contributions.entries()) {
  const previous = owners.get(contribution.id)
  if (previous) throw new Error('Duplicate Dashboard extension ' + contribution.id + ': ' + previous + ' and ' + sources[index])
  owners.set(contribution.id, sources[index])
}
mountDashboard(document.getElementById('root'), { ...config, pages: [diagnosticsDashboardPage, ...(config.pages ?? [])] }, contributions, ${JSON.stringify(dependencies)})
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
        'react-hook-form',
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
    base: (project.dashboard?.path ?? '/dashboard') + '/',
    define: {
      __AONIDA_DASHBOARD_PATH__: JSON.stringify(project.dashboard?.path ?? '/dashboard'),
      __AONIDA_API_PATH__: JSON.stringify(project.api?.path ?? '/api'),
    },
    plugins: [browserBoundary(), react(), stylesheet || sourceDirectory ? tailwindcss() : false],
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: sourceDirectory ? [
        translations,
        { find: /^aonida\/ui(?:\/react)?$/, replacement: resolve(sourceDirectory, '../ui.ts') },
        { find: /^aonida\/icons$/, replacement: resolve(sourceDirectory, '../icons.ts') },
        { find: 'aonida/dashboard.css', replacement: resolve(sourceDirectory, 'styles/styles.css') },
        { find: /^aonida\/dashboard$/, replacement: resolve(sourceDirectory, 'index.ts') },
        { find: 'aonida/dashboard/assets/content-icons.js', replacement: resolve(sourceDirectory, 'assets/content-icons.ts') },
        { find: /^aonida\/dashboard\/i18n$/, replacement: resolve(sourceDirectory, 'i18n/index.ts') },
        { find: /^aonida\/dashboard\/modules\/([a-z-]+)$/, replacement: resolve(sourceDirectory, '../../../modules/$1/dashboard/index.tsx') },
        { find: /^aonida\/dashboard\/((?:api|components|extensions|hooks|i18n|layouts|models|navigation|playground|workspace)\/(?:[\w-]+\/)*[\w.-]+\.js)$/, replacement: resolve(sourceDirectory, '$1') },
        { find: /^@aonida\/modules\/([a-z-]+)\/dashboard\/((?:[\w-]+\/)*[\w.-]+\.js)$/, replacement: resolve(sourceDirectory, '../../../modules/$1/dashboard/$2') },
      ] : [translations],
    },
  }
}

export async function buildDashboard(project: AppConfig, root: string, outDir: string, features?: FeatureDiscovery): Promise<void> {
  // Vite wraps plugin errors. Retain the controlled diagnostic for this build only.
  let denied: Error | undefined
  const config = await dashboardConfig(project, root, undefined, features, error => { denied ??= error })
  try { await build({ ...config, mode: 'production', build: { outDir, assetsDir: '_assets', emptyOutDir: true } }) }
  catch (error) { throw denied ?? error }
}

export async function developDashboard(project: AppConfig, root: string, port: number, api: URL, features?: FeatureDiscovery) {
  // The maintainer checkout can serve the Dashboard and its module views from source.
  const workspaceSource = fileURLToPath(new URL('../../../../../src/dashboard', import.meta.url))
  const sourceDirectory = await Bun.file(resolve(workspaceSource, 'index.ts')).exists() ? workspaceSource : undefined
  const config = await dashboardConfig(project, root, sourceDirectory, features)
  const proxy = { target: api.origin, changeOrigin: false }
  const dashboardPath = project.dashboard?.path ?? '/dashboard'
  const proxyPaths = [project.api?.path ?? '/api', '/health', '/.well-known']
  // The CLI owns shutdown for both servers. Vite middleware mode leaves process signals with the caller.
  const http = createHttpServer()
  const server = await createServer({
    ...config,
    plugins: [...(Array.isArray(config.plugins) ? config.plugins : [config.plugins]), developmentOverlay(), dashboardTranslationHmr(project, root, features)],
    mode: 'development',
    server: {
      middlewareMode: { server: http },
      hmr: { server: http },
      fs: {
        allow: [
          root,
          ...(sourceDirectory ? [sourceDirectory, ...moduleDashboardDirectories.map(id => resolve(sourceDirectory, '../../../modules', id, 'dashboard'))] : []),
          ...(features?.resolved.filter(entry => entry.owner.startsWith('module:') &&
            (entry.kind === 'dashboard' || entry.kind === 'translation' && entry.channel === 'dashboard')).map(entry => dirname(entry.file)) ?? []),
        ],
        deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
          '**/*.server.*', '**/app.config.*', '**/services/**', '**/notifications/{emails,sms}/**', '**/{.aonida,.tbd}/{build,build-*}/**'],
      },
      proxy: Object.fromEntries(proxyPaths.map(path => ['^' + path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/|[?]|$)', proxy])),
    },
  })
  http.on('request', (request, response) => {
    const match = /^(\/[^?]*)(\?.*)?$/.exec(request.url ?? '')
    if (!match?.[1] || !developmentRoute(match[1], dashboardPath, proxyPaths)) {
      response.writeHead(404).end()
      return
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      const redirect = dashboardRedirect(match[1], match[2] ?? '', dashboardPath)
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
