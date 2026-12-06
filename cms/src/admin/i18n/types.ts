import type { en } from './translations/en.js'

type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other'
type PluralKey<T> = {
  [K in keyof T & string]: K extends `${infer Key}_${PluralCategory}` ? `${Key}_${PluralCategory}` : never
}[keyof T & string]

type PartialMessages<T> = {
  readonly [K in keyof T]?: T[K] extends string ? string : PartialMessages<T[K]>
} & { readonly [K in PluralKey<T>]?: string }

export interface TranslationMessages {
  readonly [key: string]: string | TranslationMessages
}

export type DashboardTranslations<Modules = Record<never, never>> = Omit<PartialMessages<typeof en>, 'modules'> & {
  readonly modules?: { readonly [K in keyof Modules]?: PartialMessages<Modules[K]> }
}

export interface DashboardI18nConfig<Modules = undefined> {
  readonly defaultLanguage?: string
  readonly languages?: Readonly<Record<string, { readonly label?: string }>>
  readonly translations?: Readonly<Record<string, Modules extends undefined
    ? Omit<DashboardTranslations, 'modules'> & { readonly modules?: Readonly<Record<string, TranslationMessages>> }
    : DashboardTranslations<Modules>>>
}

export interface DashboardI18nResources {
  readonly defaultLanguage: string
  readonly languages: Readonly<Record<string, { readonly label?: string }>>
  readonly translations: Readonly<Record<string, TranslationMessages>>
  readonly moduleTranslations: Readonly<Record<string, TranslationMessages>>
}

export type LocalizedDashboardText = string | Readonly<Record<string, string>>

type MessagePaths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : T[K] extends object ? `${K}.${MessagePaths<T[K]>}` : never
}[keyof T & string]
type WithoutPlural<K extends string> = K extends `${infer Key}_${PluralCategory}` ? Key : K
type MessageAt<T, K extends string> = K extends keyof T ? T[K]
  : K extends `${infer First}.${infer Rest}` ? First extends keyof T ? MessageAt<T[First], Rest> : never : never
type PlaceholderName<T extends string> = T extends `${infer Name},${string}` ? Name : T
type Placeholders<T> = T extends `${string}{{${infer Name}}}${infer Rest}` ? PlaceholderName<Name> | Placeholders<Rest> : never

export type DashboardMessageKey = WithoutPlural<MessagePaths<typeof en>>
export type DashboardMessageArguments<K extends DashboardMessageKey> =
  [MessageAt<typeof en, `${K}_other`>] extends [never]
    ? { [P in Placeholders<MessageAt<typeof en, K>>]: string | number }
    : { count: number } & { [P in Exclude<Placeholders<MessageAt<typeof en, `${K}_other`>>, 'count'>]: string | number }
