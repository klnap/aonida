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
import type { ApplicationConfig } from './config.js'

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
const browserEntries = /^(?:dashboard(?:\.css|-contract)?|browser|media(?:\/react|\/image-processing)?|rich-text(?:\/react|\/toc)?|sdk|ui(?:\/react)?)$/

function browserBoundary(): PluginOption {
  return {
    name: 'aonida:dashboard-browser-boundary',
    enforce: 'pre',
    resolveId(source) {
      const specifier = source.split('?')[0]!
      if (/^@aonida\/(?:runtime\/postgres|http|cli|mcp)(?:\/|$)/.test(specifier) ||
        /^@aonida\/(?:cms|backend)(?:\/|$)/.test(specifier) &&
        !browserEntries.test(specifier.replace(/^@aonida\/(?:cms|backend)\/?/, ''))) {
        this.error(`Server package ${specifier} cannot be imported by the Dashboard.`)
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

async function dashboardConfig(project: ApplicationConfig, root: string, sourceDirectory?: string): Promise<InlineConfig> {
  const host = resolve(root, sourceDirectory ? '.aonida/dashboard-source' : '.aonida/dashboard')
  const browserEntry = project.dashboard?.entry
  const stylesheet = project.dashboard?.styles
  const extension = browserEntry
    ? `import config from ${JSON.stringify(await browserPath(root, host, browserEntry, 'dashboard.entry'))}\n`
    : ''
  const css = stylesheet ? await browserPath(root, host, stylesheet, 'dashboard.styles') : '@aonida/cms/dashboard.css'
  const favicon = project.dashboard?.favicon
  const icon = favicon
    ? resolve(host, await browserPath(root, host, favicon, 'dashboard.favicon'))
    : new URL(import.meta.resolve('@aonida/dashboard/favicon.svg'))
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
    writeFile(resolve(host, 'main.js'), `import { mountDashboard } from '@aonida/cms/dashboard'\nimport ${JSON.stringify(css)}\n${extension}mountDashboard(document.getElementById('root')${browserEntry ? ', config' : ''})\n`),
  ])
  return {
    configFile: false,
    envDir: false,
    envPrefix: ['PUBLIC_', 'TBD_PUBLIC_'],
    publicDir: false,
    // Let Vite resolve the packaged Dashboard’s SVG asset glob before serving it.
    optimizeDeps: { exclude: ['@aonida/cms/dashboard', '@aonida/dashboard'] },
    root: host,
    base: '/dashboard/',
    plugins: [browserBoundary(), react(), stylesheet || sourceDirectory ? tailwindcss() : false],
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: sourceDirectory ? {
        '@aonida/cms/dashboard': resolve(sourceDirectory, 'index.ts'),
        '@aonida/cms/dashboard.css': resolve(sourceDirectory, 'styles/styles.css'),
      } : {},
    },
  }
}

export async function buildDashboard(project: ApplicationConfig, root: string, outDir: string): Promise<void> {
  const config = await dashboardConfig(project, root)
  await build({ ...config, mode: 'production', build: { outDir, assetsDir: '_assets', emptyOutDir: true } })
}

export async function developDashboard(project: ApplicationConfig, root: string, port: number, api: URL) {
  // The Dashboard package ships dist only. Its sibling source is available in the maintainer checkout.
  const workspaceSource = fileURLToPath(new URL('../../dashboard/src', import.meta.url))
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
        allow: sourceDirectory ? [root, sourceDirectory] : [root],
        deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
          '**/*.server.*', '**/aonida.config.*', '**/cms.config.*', '**/{.aonida,.tbd}/{build,build-*}/**'],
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
