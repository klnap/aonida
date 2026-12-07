import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import type { PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createDashboardOverlay } from './vite-overlay'

const appRoot = dirname(fileURLToPath(import.meta.url))
const dashboardSource = resolve(appRoot, '../../packages/dashboard/src')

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

export default defineConfig(({ command, mode }) => ({
  root: resolve(appRoot, 'dashboard'),
  base: '/dashboard/',
  plugins: [
    react(),
    tailwindcss(),
    // Visulima enhances Vite's existing overlay. Keep its HMR transport enabled.
    command === 'serve' && mode === 'development' && developmentOverlay(),
  ],
  resolve: {
    dedupe: ['react', 'react-dom'],
    // Preserve the published package entrypoints for compiled builds.
    ...(command === 'serve' ? {
      alias: {
        '@klnap/dashboard/styles.css': resolve(dashboardSource, 'styles/styles.css'),
        '@klnap/dashboard': resolve(dashboardSource, 'index.ts'),
      },
    } : {}),
  },
  server: {
    host: '127.0.0.1',
    port: Number(process.env.DASHBOARD_PORT ?? 5173),
    strictPort: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${process.env.DASHBOARD_API_PORT ?? 4173}`, changeOrigin: false },
    },
  },
  build: {
    outDir: resolve(appRoot, 'dist/dashboard'),
    assetsDir: '_assets',
    emptyOutDir: true,
  },
}))
