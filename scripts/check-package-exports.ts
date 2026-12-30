import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

type PackageManifest = {
  name: string
  exports?: Record<string, string | Record<string, string>>
  bin?: Record<string, string>
}
type PackPreview = { files: { path: string }[] }

const packages = ['packages/aonida', 'packages/sdk', 'packages/create-aonida']
const failures: string[] = []

for (const directory of packages) {
  const cwd = new URL(`../${directory}/`, import.meta.url)
  const manifest: PackageManifest = await Bun.file(new URL('package.json', cwd)).json()
  const preview = Bun.spawnSync(['npm', 'pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: fileURLToPath(cwd),
    stderr: 'inherit',
  })
  if (!preview.success)
    throw new Error(`Could not inspect the package contents of ${manifest.name}`)
  const packs: PackPreview[] = JSON.parse(preview.stdout.toString())
  const pack = packs[0]
  if (packs.length !== 1 || !pack)
    throw new Error(`Expected one package preview for ${manifest.name}`)
  const files = new Set(pack.files.map((file) => file.path))

  // The actual Bun artifact and npm's preview must describe the same public package.
  const temp = await mkdtemp(join(tmpdir(), 'aonida-pack-'))
  try {
    const archive = join(temp, 'consumer.tgz')
    const packed = Bun.spawnSync(['bun', 'pm', 'pack', '--ignore-scripts', '--filename', archive], {
      cwd: fileURLToPath(cwd),
    })
    if (!packed.success) throw new Error('Bun pack failed for ' + manifest.name)
    const listed = Bun.spawnSync(['tar', '-tzf', archive])
    if (!listed.success) throw new Error('Cannot list the Bun archive for ' + manifest.name)
    const entries = listed.stdout.toString().trimEnd().split(/\r?\n/)
    const actual = new Set(entries)
    if (
      actual.size !== entries.length ||
      actual.size !== files.size ||
      [...files].some((file) => !actual.has('package/' + file))
    )
      failures.push(manifest.name + ' has divergent Bun and npm file manifests')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }

  const skills = [
    'dist/docs/skills/aonida/SKILL.md',
    'dist/docs/skills/aonida-development/SKILL.md',
  ]
  requireFile('guidance', 'README.md')
  if (directory === 'packages/aonida') {
    for (const path of ['dist/docs/index.md', ...skills])
      requireFile('consumer documentation', path)
  }
  if (directory === 'packages/create-aonida') requireFile('starter', 'dist/starter/AGENTS.md')
  for (const file of files) {
    if (
      /(^|\/)SKILL\.md$/i.test(file) &&
      !(directory === 'packages/aonida' && skills.includes(file))
    )
      failures.push(manifest.name + ' contains an unexpected skill: ' + file)
    if (
      /(^|\/)(?:CLAUDE|AGENTS(?:\.override)?)\.md$|(^|\/)\.agents\//.test(file) &&
      !(directory === 'packages/create-aonida' && file === 'dist/starter/AGENTS.md')
    )
      failures.push(manifest.name + ' contains unexpected agent instructions: ' + file)

    if (
      !(directory === 'packages/create-aonida' && file === 'dist/starter/.env.example') &&
      /(^|\/)(?:\.env(?:\..*)?|\.npmrc|.*\.(?:pem|key|p12|pfx|tgz|log|dump))$/i.test(file)
    )
      failures.push(manifest.name + ' includes an unexpected operational artifact')

    if (/\.(?:test|type-test)\.(?:js|d\.ts|ts|tsx)$/.test(file))
      failures.push(`${manifest.name} includes a test file: ${file}`)
  }

  function requireFile(entry: string, target: string) {
    if (!files.has(target))
      failures.push(`${manifest.name} ${entry} is missing from the package: ${target}`)
  }

  requireFile('license', 'LICENSE')
  if (directory === 'packages/create-aonida')
    requireFile('starter license', 'dist/starter/LICENSE.aonida')
  if (directory === 'packages/aonida') {
    const screeningNotice = 'dist/third-party/pwdb-MIT.txt'
    requireFile('password screening attribution', screeningNotice)
    if (files.has(screeningNotice)) {
      const license = await Bun.file(new URL(screeningNotice, cwd)).text()
      if (
        !license.includes('Copyright (c) 2020 Ata Hakçıl') ||
        !license.includes('THE SOFTWARE IS PROVIDED')
      )
        failures.push('Incomplete password screening MIT attribution')
    }
    const notice = 'dist/third-party/payload-redirect-MIT.txt'
    requireFile('redirect attribution', notice)
    if (files.has(notice)) {
      const license = await Bun.file(new URL(notice, cwd)).text()
      if (
        !license.includes('Permission is hereby granted') ||
        !license.includes('Copyright (c) klnap') ||
        !license.includes('THE SOFTWARE IS PROVIDED')
      )
        failures.push('Incomplete redirect MIT attribution')
    }
    for (const notice of [
      'CHILLAX-ATTRIBUTION.txt',
      'CIRCLE-FLAGS-LICENSE.txt',
      'LOCALE-CATALOGUE-LICENSE.txt',
      'MEDUSA-LICENSE.txt',
      'SHADCN-LICENSE.txt',
      'fonts/Inter-OFL.txt',
      'fonts/NOTICE.txt',
      'fonts/Roboto-Mono-OFL.txt',
    ])
      requireFile('dashboard attribution', 'dist/packages/aonida/src/dashboard/' + notice)
  }

  for (const [entry, conditions] of Object.entries(manifest.exports ?? {})) {
    const targets = (typeof conditions === 'string' ? [conditions] : Object.values(conditions)).map(
      (target) => target.replace(/^\.\//, ''),
    )
    if (!entry.includes('*')) {
      for (const target of targets) requireFile(entry, target)
      continue
    }

    // Every packed substitution must work under each declared export condition.
    const substitutions = new Set<string>()
    for (const target of targets) {
      const [prefix, suffix] = target.split('*')
      if (prefix === undefined || suffix === undefined || target.split('*').length !== 2) {
        throw new Error(`Expected one wildcard in ${manifest.name} ${entry}: ${target}`)
      }
      for (const file of files) {
        if (
          file.startsWith(prefix) &&
          file.endsWith(suffix) &&
          file.length > prefix.length + suffix.length
        ) {
          substitutions.add(file.slice(prefix.length, file.length - suffix.length))
        }
      }
    }
    if (!substitutions.size) failures.push(`${manifest.name} ${entry} matches no packaged files`)
    for (const value of substitutions) {
      for (const target of targets)
        requireFile(entry.replace('*', value), target.replace('*', value))
    }
  }

  for (const [bin, target] of Object.entries(manifest.bin ?? {})) {
    requireFile(`bin ${bin}`, target.replace(/^\.\//, ''))
  }
  console.log(
    `Checked export and executable targets for ${manifest.name} (${files.size} packaged files)`,
  )
}

if (failures.length) {
  for (const failure of failures) console.error(failure)
  process.exitCode = 1
}
