#!/usr/bin/env bun

import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { log } from '@clack/prompts'

const args = process.argv.slice(2)
if (!args.length || args.includes('--help')) {
  console.log('Usage: bun create aonida <directory> [--no-install]')
} else {
  try {
    const [directory, flag, ...rest] = args
    if (!directory || directory.startsWith('-') || rest.length || flag && flag !== '--no-install') {
      throw new Error('Provide a project directory and optionally --no-install.')
    }
    const destination = resolve(directory)
    const name = basename(destination)
    if (!/^[a-z0-9][a-z0-9._-]{0,213}$/.test(name) || name === 'node_modules') {
      throw new Error('Use a lowercase project directory name containing letters, digits, dots, underscores or hyphens.')
    }
    const starter = fileURLToPath(new URL('./dist/starter/', import.meta.url))
    if (!await Bun.file(join(starter, 'package.json')).exists()) throw new Error('The creator package is missing its starter files.')
    await mkdir(destination)
    await Promise.all((await readdir(starter)).map(name => cp(join(starter, name), join(destination, name), { recursive: true, force: false, errorOnExist: true })))
    await rename(join(destination, 'gitignore'), join(destination, '.gitignore'))
    const packageFile = join(destination, 'package.json')
    const manifest = JSON.parse(await readFile(packageFile, 'utf8'))
    manifest.name = name
    await writeFile(packageFile, JSON.stringify(manifest, null, 2) + '\n')
    await mkdir(join(destination, 'migrations'), { recursive: true })
    if (!flag) {
      const install = Bun.spawn([process.execPath, 'install'], { cwd: destination, stdout: 'inherit', stderr: 'inherit' })
      if (await install.exited !== 0) throw new Error('Project created. Run bun install in the project directory to retry installation.')
    }
    log.success(`Created ${relative(process.cwd(), destination)}.`)
    log.message('Configure your environment from .env.example. On a fresh database run `bun run aonida migrate` first to apply the framework migrations, then `bun run aonida migration:create` and `bun run aonida migrate` to install your model schema.')
  } catch (error) {
    log.error(error instanceof Error && error.code === 'EEXIST' ? 'The project destination already exists.' : error instanceof Error ? error.message : 'Project creation failed.')
    process.exitCode = 1
  }
}
