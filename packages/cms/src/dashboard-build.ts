import { createServer as createHttpServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { build, createServer } from 'vite'
import type { InlineConfig, PluginOption } from 'vite'
import { createDashboardOverlay } from './vite-overlay.js'
import react from '@vitejs/plugin-react'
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

async function dashboardConfig(project: ApplicationConfig, root: string): Promise<InlineConfig> {
  const host = resolve(root, '.tbd/dashboard')
  const browserEntry = project.dashboard?.entry
  let extension = ''
  if (browserEntry) {
    const file = resolve(root, browserEntry)
    const fromProject = relative(root, file)
    if (!fromProject || fromProject === '..' || fromProject.startsWith(`..${sep}`) || isAbsolute(fromProject) || !await Bun.file(file).exists()) {
      throw new Error('dashboard.entry must point to an existing browser module inside the application.')
    }
    const specifier = relative(host, file).split(sep).join('/')
    extension = `import config from ${JSON.stringify(specifier.startsWith('.') ? specifier : `./${specifier}`)}\n`
  }
  await mkdir(host, { recursive: true })
  await Promise.all([
    writeFile(resolve(host, 'index.html'), await readFile(new URL('./dashboard.html', import.meta.url))),
    writeFile(resolve(host, 'main.js'), `import { mountDashboard } from '@klnap/cms/dashboard'\n${extension}mountDashboard(document.getElementById('root')${browserEntry ? ', config' : ''})\n`),
  ])
  return {
    configFile: false,
    envDir: false,
    envPrefix: 'TBD_PUBLIC_',
    root: host,
    base: '/dashboard/',
    plugins: [react()],
    resolve: { dedupe: ['react', 'react-dom'] },
  }
}

export async function buildDashboard(project: ApplicationConfig, root: string, outDir: string): Promise<void> {
  const config = await dashboardConfig(project, root)
  await build({ ...config, mode: 'production', build: { outDir, assetsDir: '_assets', emptyOutDir: true } })
}

export async function developDashboard(project: ApplicationConfig, root: string, port: number, api: URL) {
  const config = await dashboardConfig(project, root)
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
      fs: { allow: [root] },
      proxy: Object.fromEntries(proxyPaths.map(path => [path, proxy])),
    },
  })
  http.on('request', (request, response) => {
    if (request.url === '/') {
      response.writeHead(302, { Location: '/dashboard/' }).end()
      return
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
