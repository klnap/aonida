import { expect, test } from 'vite-plus/test'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const fixture = join(repository, 'tooling/maintainers/fixtures/astro')
let environment
const bun = process.env.BUN ?? 'bun'

function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    env: environment,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 300_000,
  })
}

test.skipIf(process.env.AONIDA_ASTRO_INSTALLED_CONSUMER !== '1')('packed SDK rebuilds paginated localized Astro static output', async () => {
  const temporary = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), 'aonida-astro-consumer-'))
  const project = join(temporary, 'consumer')
  const archive = join(temporary, 'aonida-sdk.tgz')
  environment = {
    PATH: process.env.PATH, HOME: join(temporary, 'home'), TMPDIR: join(temporary, 'tmp'),
    CI: '1', NX_DAEMON: 'false', npm_config_registry: 'https://registry.npmjs.org',
    BUN_CONFIG_REGISTRY: 'https://registry.npmjs.org',
  }
  try {
    run(bun, ['run', '--filter', '@aonida/sdk', 'build'], repository)
    run(bun, ['pm', 'pack', '--filename', archive], join(repository, 'packages/sdk'))
    await cp(fixture, project, { recursive: true })

    run(bun, ['install', '--frozen-lockfile', '--no-progress'], project)
    const installedSdkPath = join(project, 'node_modules/@aonida/sdk')
    await mkdir(installedSdkPath, { recursive: true })
    const entries = run('tar', ['-tzf', archive], temporary).trim().split('\n')
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) {
      expect(entry.startsWith('package/')).toBe(true)
      expect(entry.split('/')).not.toContain('..')
    }
    run('tar', ['-xzf', archive, '-C', installedSdkPath, '--strip-components=1'], temporary)
    const installedSdk = await realpath(installedSdkPath)
    expect(installedSdk).not.toBe(await realpath(join(repository, 'packages/sdk')))
    const installedManifest = JSON.parse(await readFile(join(installedSdk, 'package.json'), 'utf8'))
    expect(installedManifest).toMatchObject({ name: '@aonida/sdk', version: '0.1.0' })
    const runtimeDependencies = Object.keys({
      ...installedManifest.dependencies,
      ...installedManifest.optionalDependencies,
      ...installedManifest.peerDependencies,
    })
    for (const forbidden of [
      'next', '@astrojs/node', '@astrojs/cloudflare', '@astrojs/vercel', 'pg', 'postgres', 'postgres-js',
      'better-sqlite3', 'sqlite3', '@prisma/client', 'drizzle-orm',
    ]) expect(runtimeDependencies).not.toContain(forbidden)
    const fixtureManifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'))
    expect(Object.keys(fixtureManifest.dependencies).sort()).toEqual(['astro'])
    expect(Object.keys(fixtureManifest.devDependencies ?? {})).toEqual([])
    expect(await readFile(join(project, 'astro.config.mjs'), 'utf8')).toContain("output: 'static'")
    expect(await readFile(join(installedSdk, 'dist/index.js'), 'utf8')).toContain('localizedStaticPaths')
    expect(await readFile(join(installedSdk, 'dist/index.d.ts'), 'utf8')).toContain('localizedStaticPaths')
    run(bun, ['run', 'build'], project)

    const expected = [
      ['en', 'first', 'article-1', 'First article', 'First summary', 'First body text.'],
      ['en', 'second', 'article-2', 'Second article', 'Second summary', 'Second body text.'],
      ['en', 'third', 'article-3', 'Third article', 'Third summary', 'Third body text.'],
      ['pl', 'pierwszy', 'article-1', 'Pierwszy artykuł', 'Pierwszy opis', 'Treść pierwszego artykułu.'],
      ['pl', 'drugi', 'article-2', 'Drugi artykuł', 'Drugi opis', 'Treść drugiego artykułu.'],
      ['pl', 'trzeci', 'article-3', 'Trzeci artykuł', 'Trzeci opis', 'Treść trzeciego artykułu.'],
    ]
    const route = ([locale, slug]) => join(locale, slug, 'index.html')
    const output = async () => {
      const files = new Map()
      async function visit(directory) {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name)
          if (entry.isDirectory()) await visit(path)
          else files.set(path.slice(join(project, 'dist').length + 1), await readFile(path, 'utf8'))
        }
      }
      await visit(join(project, 'dist'))
      return files
    }
    const initial = await output()
    const assertBrowserIsolation = files => {
      const browserModules = [...files].flatMap(([path, html]) => {
        if (!path.endsWith('.html')) return []
        return [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(([source]) => ({ path, source }))
      })
      const browserCode = [...files].filter(([path]) => path.endsWith('.js') || path.endsWith('.mjs'))
      expect(browserModules).toEqual([])
      expect(browserCode).toEqual([])
    }
    expect([...initial.values()].join('')).not.toContain('AONIDA_ASTRO_PRIVATE_CANARY_338')
    assertBrowserIsolation(initial)
    expect([...initial.keys()].filter(path => path.endsWith('index.html')).sort((a, b) => a.localeCompare(b))).toEqual(expected.map(route).sort((a, b) => a.localeCompare(b)))
    for (const [locale, slug, id, title, description, body] of expected) {
      const html = initial.get(route([locale, slug]))
      expect(html).toMatch(new RegExp(`<html lang="${locale}"`))
      expect(html).toMatch(new RegExp(`<title>${title}</title>`))
      expect(html).toMatch(new RegExp(`<meta name="description" content="${description}"`))
      expect(html).toMatch(new RegExp(`<main data-record-id="${id}"`))
      expect(html).toContain(body)
      expect(html).toContain(`rel="canonical" href="https://example.test/${locale}/${slug}/"`)
      expect(html).toContain('rel="alternate" hreflang="en"')
      expect(html).toContain('rel="alternate" hreflang="pl"')
    }
    expect(expected).toHaveLength(6)
    const initialSitemap = initial.get('sitemap.xml')
    for (const [locale, slug] of expected)
      expect(initialSitemap).toContain(`<loc>https://example.test/${locale}/${slug}/</loc>`)
    expect(initialSitemap.match(/<url>/g)).toHaveLength(6)

    run(bun, ['run', 'build'], project)
    const repeated = await output()
    expect(repeated).toEqual(initial)

    const dataFile = join(project, 'src/articles.json')
    const articles = JSON.parse(await readFile(dataFile, 'utf8'))
    articles.en[0].slug = 'renamed'
    articles.pl[1].slug = 'pierwszy'
    await writeFile(dataFile, JSON.stringify(articles, null, 2) + '\n')
    let failedBuild
    try { run(bun, ['run', 'build'], project) }
    catch (error) { failedBuild = error }
    expect(failedBuild?.status).not.toBeUndefined()
    expect(String(failedBuild?.stderr) + String(failedBuild?.stdout)).toContain('Static route collision')
    expect((await output()).has('en/renamed/index.html')).toBe(false)

    articles.pl = articles.pl.filter(article => article.id !== 'article-2')
    await writeFile(dataFile, JSON.stringify(articles, null, 2) + '\n')
    run(bun, ['run', 'build'], project)
    const changed = await output()
    assertBrowserIsolation(changed)
    expect([...changed.values()].join('')).not.toContain('AONIDA_ASTRO_PRIVATE_CANARY_338')
    const changedRoutes = [...changed.keys()].filter(path => path.endsWith('index.html')).sort((a, b) => a.localeCompare(b))
    expect(changedRoutes).toEqual([
      'en/renamed/index.html', 'en/second/index.html', 'en/third/index.html',
      'pl/pierwszy/index.html', 'pl/trzeci/index.html',
    ])
    expect(changed.has('en/first/index.html')).toBe(false)
    expect(changed.has('pl/drugi/index.html')).toBe(false)
    expect(changed.get('en/renamed/index.html')).toContain('First body text.')
    expect(changed.get('en/renamed/index.html')).toContain('rel="canonical" href="https://example.test/en/renamed/"')
    const changedSitemap = changed.get('sitemap.xml')
    expect(changedSitemap).not.toContain('/en/first/')
    expect(changedSitemap).not.toContain('/pl/drugi/')
    expect(changedSitemap.match(/<url>/g)).toHaveLength(5)
    for (const path of ['en/renamed/', 'en/second/', 'en/third/', 'pl/pierwszy/', 'pl/trzeci/'])
      expect(changedSitemap).toContain(`<loc>https://example.test/${path}</loc>`)
    expect(changed.get('pl/pierwszy/index.html')).toBe(initial.get('pl/pierwszy/index.html').replace('https://example.test/en/first/', 'https://example.test/en/renamed/'))
    const withdrawnAlternate = '<link rel="alternate" hreflang="pl" href="https://example.test/pl/drugi/">'
    expect(initial.get('en/second/index.html')).toContain(withdrawnAlternate)
    expect(changed.get('en/second/index.html')).toBe(initial.get('en/second/index.html').replace(withdrawnAlternate, ''))
    for (const path of ['en/third/index.html', 'pl/trzeci/index.html'])
      expect(changed.get(path)).toBe(initial.get(path))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}, 600_000)
