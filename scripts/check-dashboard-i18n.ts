import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findKeys } from 'i18next-cli'
import ts from 'typescript'
import { builtInDashboardTranslations } from '../packages/aonida/src/dashboard/i18n/config.ts'
import { resolveDashboardI18n } from '../packages/aonida/src/models/i18n.ts'
import type { TranslationMessages } from '../packages/aonida/src/dashboard/i18n/types.ts'
import config from '../i18next.config.ts'

const resources = new Map<string, string>()
function flatten(messages: object, prefix = '', target = resources): void {
  for (const [name, value] of Object.entries(messages)) {
    const key = prefix ? `${prefix}.${name}` : name
    if (typeof value === 'string') {
      if (!value.trim()) throw new Error(`English message "${key}" is empty.`)
      target.set(key, value)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, key, target)
    else throw new Error(`Dashboard message "${key}" must be text.`)
  }
}

function propertyName(name: ts.PropertyName): string | undefined {
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined
}

function literalCatalog(node: ts.Expression): unknown {
  if (ts.isStringLiteralLike(node)) return node.text
  if (!ts.isObjectLiteralExpression(node)) throw new Error('Expected a literal catalog.')
  const entries = new Map<string, unknown>()
  for (const property of node.properties) {
    const name = ts.isPropertyAssignment(property) ? propertyName(property.name) : undefined
    if (!name || entries.has(name) || !ts.isPropertyAssignment(property)) throw new Error('Expected unique literal translation keys.')
    entries.set(name, literalCatalog(property.initializer))
  }
  return Object.fromEntries(entries)
}

const modules: { name: string; dashboardTranslations: Readonly<Record<string, TranslationMessages>> }[] = []
for (const pattern of ['{modules,apps}/**/*.{ts,tsx}', 'packages/modules/**/*.{ts,tsx}', 'packages/aonida/src/**/*.{ts,tsx}']) {
for await (const file of new Bun.Glob(pattern).scan()) {
  const contents = await readFile(file, 'utf8')
  if (!contents.includes('dashboardTranslations')) continue
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true)
  function visitModule(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = node.properties.filter(ts.isPropertyAssignment)
      const declaration = properties.find(property => propertyName(property.name) === 'dashboardTranslations')
      const name = properties.find(property => propertyName(property.name) === 'name')?.initializer
      if (declaration && name && ts.isStringLiteralLike(name)) {
        if (ts.isObjectLiteralExpression(declaration.initializer)) {
          modules.push({ name: name.text, dashboardTranslations: literalCatalog(declaration.initializer) as Readonly<Record<string, TranslationMessages>> })
        } else console.warn(`${file}: ${name.text} uses a computed catalog, validated at registration.`)
      }
    }
    ts.forEachChild(node, visitModule)
  }
  visitModule(source)
}
}
const moduleResources = resolveDashboardI18n(undefined, modules).moduleTranslations
const english = { ...builtInDashboardTranslations.en, ...moduleResources.en }
flatten(english)
for (const resource of Object.values(moduleResources)) {
  const translated = new Map<string, string>()
  flatten(resource, '', translated)
  for (const [key, value] of translated) if (!resources.has(key)) resources.set(key, value)
}
const englishPlural = /_(?:zero|one|other)$/
const pluralKey = /_(?:zero|one|two|few|many|other)$/
const placeholders = (value: string) => new Set([...value.matchAll(/\{\{\s*-?\s*([^},\s]+)[^}]*\}\}/g)].map(match => match[1]!))

const sourceErrors: string[] = []
const { allKeys } = await findKeys(config, undefined, sourceErrors)
const used = new Set<string>()
const declaredEnglish = new Map<string, string>()
flatten(english, '', declaredEnglish)
let incomplete = sourceErrors.length > 0
for (const error of sourceErrors) console.error(error)
for (const entry of allKeys.values()) {
  if (entry.ns && entry.ns !== 'dashboard') continue
  const forms = entry.hasCount && !entry.isExpandedPlural && !resources.has(entry.key)
    ? [`${entry.key}_one`, `${entry.key}_other`] : [entry.key]
  for (const key of forms) {
    used.add(key)
    const baseKey = key.replace(pluralKey, '')
    if (pluralKey.test(key)) used.add(baseKey)
    if (!resources.has(key) && !resources.has(baseKey)) {
      console.error(`Missing Dashboard translation: ${key}`)
      incomplete = true
    }
  }
}
for (const [key, text] of declaredEnglish) {
  if (!englishPlural.test(key)) continue
  const base = key.replace(englishPlural, '')
  const one = declaredEnglish.get(`${base}_one`)
  const other = declaredEnglish.get(`${base}_other`)
  const names = placeholders(text)
  const expected = other ? placeholders(other) : new Set<string>()
  if (!one || !other || [...names].some(name => !expected.has(name)) ||
      [...expected].some(name => name !== 'count' && !names.has(name))) {
    console.error(`Invalid English plural contract: ${key}`)
    incomplete = true
  }
}
for (const [language, resource] of Object.entries(moduleResources)) {
  if (language === 'en') continue
  const messages = new Map<string, string>()
  flatten(resource, '', messages)
  for (const [key, value] of messages) {
    const english = declaredEnglish.get(key) ?? declaredEnglish.get(key.replace(/_(?:zero|one|two|few|many|other)$/, '_other'))
    if (english === undefined) continue
    const base = placeholders(english)
    const actual = placeholders(value)
    if ([...actual].some(name => !base.has(name)) || [...base].some(name => name !== 'count' && !actual.has(name))) {
      console.error(`Invalid module interpolation: ${language}.${key}`)
      incomplete = true
    }
  }
}
for (const key of resources.keys()) {
  if (!used.has(key) && !used.has(key.replace(pluralKey, ''))) console.warn(`No static call site for: ${key}`)
}

// The CLI handles extraction. This covers direct operational sinks outside JSX.
const inputPatterns = typeof config.extract.input === 'string' ? [config.extract.input] : config.extract.input
for (const pattern of inputPatterns) {
  for await (const file of new Bun.Glob(pattern).scan()) {
    if (file.endsWith('.generated.ts') || file.startsWith('packages/aonida/src/dashboard/i18n/translations/')) continue
    const source = ts.createSourceFile(file, await readFile(file, 'utf8'), ts.ScriptTarget.Latest, true)
    function report(node: ts.Node, problem: string) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
      console.error(`${file}:${line + 1} ${problem}`)
      incomplete = true
    }
    function inspectReference(node: ts.CallExpression) {
      const [reference, options] = node.arguments
      if (!reference || !ts.isStringLiteralLike(reference)) return
      const value = resources.get(reference.text) ?? resources.get(`${reference.text}_other`)
      if (!value) {
        report(reference, `references unknown Dashboard key "${reference.text}".`)
        return
      }
      if (!options || !ts.isObjectLiteralExpression(options) || options.properties.some(ts.isSpreadAssignment)) return
      const names = new Set(options.properties.flatMap(property => {
        if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return []
        const name = propertyName(property.name)
        return name ? [name] : []
      }))
      const expected = placeholders(value)
      for (const name of ['ns', 'defaultValue', 'context', 'lng', 'formatParams', 'count']) names.delete(name)
      for (const name of names) if (!expected.has(name)) report(options, `provides unsupported interpolation "${name}" for "${reference.text}".`)
    }
    function inspectValue(node: ts.Expression) {
      if (ts.isConditionalExpression(node)) {
        inspectValue(node.whenTrue)
        inspectValue(node.whenFalse)
        return
      }
      const literal = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : ''
      const rawMessage = ts.isPropertyAccessExpression(node) && node.name.text === 'message'
      if (/[\p{L}]{2,}/u.test(literal) || rawMessage) {
        report(node, 'uses unstructured interface feedback.')
      }
    }
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.arguments[0]) {
        const callee = node.expression.getText(source)
        if (['t', 'i18n.t', 'message', 'uiMessage'].includes(callee)) inspectReference(node)
        if (/^(?:dashboardToast|toast)\.(?:error|info|success|warning)$/.test(callee) ||
            /^(?:setError|setNotice|setMutationError|setOperationError)$/.test(callee)) {
          inspectValue(node.arguments[0])
        }
      }
      if (ts.isNewExpression(node) && node.expression.getText(source) === 'Error') {
        const [detail] = node.arguments ?? []
        if (detail && ts.isCallExpression(detail) && detail.expression.getText(source) === 't') {
          report(node, 'stores translated text in an Error. Use structured Dashboard feedback.')
        }
      }
      if (ts.isPropertyAssignment(node) && propertyName(node.name) === 'header') inspectValue(node.initializer)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}

const directory = await mkdtemp(join(tmpdir(), 'dashboard-i18n-check-'))
try {
  await mkdir(join(directory, 'en'))
  await writeFile(join(directory, 'en', 'dashboard.json'), JSON.stringify(english))
  const lint = Bun.spawn(['bun', 'x', '--no-install', 'i18next-cli', 'lint'], {
    env: { ...process.env, DASHBOARD_I18N_CHECK_OUTPUT: join(directory, '{{language}}', '{{namespace}}.json') },
    stdout: 'inherit',
    stderr: 'inherit',
  })
  if ((await lint.exited) !== 0 || incomplete) process.exitCode = 1
} finally {
  await rm(directory, { recursive: true, force: true })
}
