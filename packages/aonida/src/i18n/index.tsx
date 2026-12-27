import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react'

import { I18nContext } from 'react-i18next'

export type TranslationChannel = 'dashboard' | 'email' | 'sms'
export type TranslationTree = { readonly [key: string]: string | TranslationTree }

export interface CatalogDescriptor<Owner extends string = string, Channel extends TranslationChannel = TranslationChannel,
  English extends TranslationTree = TranslationTree> {
  readonly owner: Owner
  readonly channel: Channel
  readonly english: English
  readonly translations: Readonly<Record<string, TranslationTree>>
}

export function defineCatalog<const Owner extends string, const Channel extends TranslationChannel,
  const English extends TranslationTree>(input: {
    readonly owner: Owner
    readonly channel: Channel
    readonly english: English
    readonly translations?: Readonly<Record<string, TranslationTree>>
  }): CatalogDescriptor<Owner, Channel, English> {
  if (!/^(?:module:)?[\w-]+(?:\.[\w-]+)*$/.test(input.owner) || ['__proto__', 'prototype', 'constructor'].includes(input.owner)) {
    throw new TypeError('Translation catalog owner must be a stable identifier.')
  }
  if (!['dashboard', 'email', 'sms'].includes(input.channel)) throw new TypeError('Unknown translation catalog channel.')
  validateTree(input.english, `${input.owner}.${input.channel}.en`)
  const translations: Record<string, TranslationTree> = {}
  for (const [locale, messages] of Object.entries(input.translations ?? {})) {
    let canonical: string
    try { canonical = Intl.getCanonicalLocales(locale)[0]! }
    catch { throw new TypeError(`Invalid translation locale: ${locale}`) }
    if (Object.hasOwn(translations, canonical)) throw new TypeError(`Duplicate normalized translation locale: ${canonical}`)
    validateTree(messages, `${input.owner}.${input.channel}.${canonical}`)
    validateOverlay(input.english, messages, `${input.owner}.${input.channel}.${canonical}`, new Intl.PluralRules(canonical).resolvedOptions().pluralCategories)
    translations[canonical] = messages
  }
  return Object.freeze({ ...input, translations: Object.freeze(translations) })
}

const interpolation = (message: string) => new Set([...message.matchAll(/{{\s*([^},\s]+)[^}]*}}/g)].map(match => match[1]!))

function validateOverlay(english: TranslationTree, translated: TranslationTree, path: string, categories: readonly string[]): void {
  for (const [key, value] of Object.entries(translated)) {
    const family = /^(.+)_(zero|one|two|few|many|other)$/.exec(key)
    let base = english[key]
    if (family && typeof english[family[1] + '_one'] === 'string' && typeof english[family[1] + '_other'] === 'string') {
      if (!categories.includes(family[2]!)) throw new TypeError(`${path}.${key} is not a plural category for this locale.`)
      base ??= english[family[1] + '_other']
    }
    if (base === undefined) throw new TypeError(`${path}.${key} is not present in the English catalog.`)
    if (typeof value !== typeof base) throw new TypeError(`${path}.${key} has a different shape from English.`)
    if (typeof value === 'string' && typeof base === 'string') {
      const expected = interpolation(base), actual = interpolation(value)
      if (expected.size !== actual.size || [...expected].some(name => !actual.has(name))) {
        throw new TypeError(`${path}.${key} has incompatible interpolation variables.`)
      }
    } else if (typeof value !== 'string' && typeof base !== 'string') validateOverlay(base, value, `${path}.${key}`, categories)
  }
}

function validateTree(tree: TranslationTree, path: string, depth = 0): void {
  if (!tree || typeof tree !== 'object' || Array.isArray(tree) || depth > 16) throw new TypeError(`${path} must be a translation object.`)
  for (const [key, value] of Object.entries(tree)) {
    if (!/^[\w-]+$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) throw new TypeError(`Invalid translation key at ${path}.${key}.`)
    if (typeof value === 'string') {
      if (!value.trim()) throw new TypeError(`${path}.${key} must be non-empty text.`)
    } else validateTree(value, `${path}.${key}`, depth + 1)
  }
}

type PluralKey<T, K extends string> = K extends `${infer Base}_other`
  ? T extends Record<`${Base}_one`, string> ? Base extends keyof T ? never : Base : never
  : never
type Paths<T> = { [K in keyof T & string]: T[K] extends string ? K | PluralKey<T, K> : T[K] extends TranslationTree ? `${K}.${Paths<T[K]>}` : never }[keyof T & string]
type ValueAt<T, K extends string> = K extends keyof T ? T[K] : K extends `${infer H}.${infer R}` ? H extends keyof T ? ValueAt<T[H], R> : never : never
type TextAt<T, K extends string> = Extract<ValueAt<T, K>, string>
type Variables<T, K extends string> = [TextAt<T, K>] extends [never]
  ? 'count' | Placeholder<TextAt<T, `${K}_one`> | TextAt<T, `${K}_other`>>
  : Placeholder<TextAt<T, K>>
type Placeholder<T extends string> = T extends `${string}{{${infer Name}}}${infer Tail}` ? Trim<Name> | Placeholder<Tail> : never
type Trim<T extends string> = T extends `${infer A},${string}` ? Trim<A> : T extends ` ${infer A}` ? Trim<A> : T extends `${infer A} ` ? Trim<A> : T
type Args<C, K extends string> = Record<Variables<C, K>, string | number> &
  ([TextAt<C, K>] extends [never] ? { count: number } : unknown)
export type TranslationKey<C extends CatalogDescriptor> = Paths<C['english']>
export type TranslationArgs<C extends CatalogDescriptor, K extends TranslationKey<C>> = Args<C['english'], K>
export type Translator<C extends CatalogDescriptor> = <K extends TranslationKey<C>>(key: K, ...args: [Variables<C['english'], K>] extends [never] ? [values?: Record<never, never>] : [values: TranslationArgs<C, K>]) => string

function lookup(tree: TranslationTree, path: string): string | undefined {
  let value: string | TranslationTree = tree
  for (const part of path.split('.')) {
    if (typeof value === 'string' || !Object.hasOwn(value, part)) return undefined
    value = value[part]!
  }
  return typeof value === 'string' ? value : undefined
}

function locales(locale: string): string[] {
  try {
    const canonical = Intl.getCanonicalLocales(locale)[0]!
    const parts = canonical.split('-')
    const values: string[] = []
    while (parts.length) { values.push(parts.join('-')); parts.pop() }
    return values
  } catch { return [] }
}

export function createTranslator<const C extends CatalogDescriptor>(catalog: C, locale: string): Translator<C> {
  const candidates = [...new Set([...locales(locale), 'en'])]
  const rules = new Map<string, Intl.PluralRules>()
  return ((key: string, values: Record<string, string | number> = {}) => {
    let message: string | undefined
    for (const candidate of candidates) {
      const resource = candidate === 'en' ? catalog.english : catalog.translations[candidate]
      if (!resource) continue
      message = lookup(resource, key)
      if (message === undefined && typeof values.count === 'number' && lookup(catalog.english, key + '_one') !== undefined &&
          lookup(catalog.english, key + '_other') !== undefined) {
        let rule = rules.get(candidate)
        if (!rule) { rule = new Intl.PluralRules(candidate); rules.set(candidate, rule) }
        message = lookup(resource, key + '_' + rule.select(values.count))
      }
      if (message !== undefined) break
    }
    if (message === undefined) return key
    return message.replace(/{{\s*([^},\s]+)[^}]*}}/g, (match, name: string) =>
      Object.hasOwn(values, name) ? String(values[name]) : match)
  }) as Translator<C>
}

interface TranslationScope { readonly catalog: CatalogDescriptor; readonly locale: string }
const TranslationContext = createContext<TranslationScope | undefined>(undefined)

export function TranslationProvider<const C extends CatalogDescriptor>(props: {
  readonly catalog: C
  readonly locale: string
  readonly children: ReactNode
}) {
  return <TranslationContext.Provider value={{ catalog: props.catalog, locale: props.locale }}>{props.children}</TranslationContext.Provider>
}

export function useTranslation<const C extends CatalogDescriptor>(catalog?: C): { readonly t: Translator<C> } {
  const scope = useContext(TranslationContext)
  const instance = useContext(I18nContext)?.i18n
  const language = () => instance?.language ?? 'en'
  const locale = useSyncExternalStore(listener => {
    instance?.on('languageChanged', listener)
    return () => { instance?.off('languageChanged', listener) }
  }, language, language)
  const selected = catalog ?? scope?.catalog
  if (!selected) throw new Error('useTranslation needs a catalog or a TranslationProvider.')
  return { t: createTranslator(selected as C, scope?.catalog === selected ? scope.locale : locale) }
}
