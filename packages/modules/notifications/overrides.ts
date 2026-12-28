import { OperationError } from 'aonida/errors'
import type { NotificationDefinition } from './types.js'

type Template<T> = NonNullable<NotificationDefinition<T>['email']>
type Scope = { readonly owner: string; readonly channel: 'email'; readonly locale?: string }
export type EmailOverride = Scope & {
  readonly type: string
  readonly validate: (data: unknown) => boolean
  readonly email: Template<Readonly<Record<string, unknown>>>
}

/** Bind presentation to the package's exported validator without allowing a replacement delivery policy. */
export function NotificationOverride<T>(definition: Pick<NotificationDefinition<T>, 'name' | 'validate'>,
  input: Scope & { readonly email: Template<NoInfer<T>> }): EmailOverride {
  const { validate, name } = definition
  const email = checkedTemplate(validate, input.email)
  return Object.freeze({ ...input, type: name, validate, email: Object.freeze(email) })
}

export function checkedTemplate<T>(validate: NotificationDefinition<T>['validate'], template: Template<T>) {
  const checked = (data: unknown) => {
    if (!validate(data)) throw new TypeError('Invalid notification presentation data.')
    return data
  }
  const email: EmailOverride['email'] = 'present' in template
    ? { owner: template.owner, present: message => template.present({ ...message, data: checked(message.data) }) }
    : {
      subject: message => template.subject({ ...message, data: checked(message.data) }),
      render: message => template.render({ ...message, data: checked(message.data) }),
    }
  return Object.freeze(email)
}

export interface Contribution { readonly source: string; readonly override: EmailOverride }
function canonical(locale: string) {
  try { return Intl.getCanonicalLocales(locale)[0] } catch { return undefined }
}

export function emailOverrides(definitions: ReadonlyMap<string, NotificationDefinition & { readonly owner?: string }>,
  contributions: readonly Contribution[]) {
  const index = new Map<string, Contribution>()
  for (const contribution of contributions) {
    const { source, override } = contribution
    const definition = definitions.get(override.type)
    const locale = override.locale === undefined ? '' : canonical(override.locale)
    if (!definition?.email || definition.owner !== override.owner || definition.validate !== override.validate ||
        override.channel !== 'email' || !definition.channels.includes('email') || locale === undefined ||
        ('present' in override.email ? typeof override.email.present !== 'function'
          : typeof override.email.render !== 'function' || typeof override.email.subject !== 'function'))
      throw new OperationError('INVALID_CONFIG', `Invalid email override for "${override.owner}/${override.type}" from "${source}".`)
    const key = override.type + '/' + locale
    const existing = index.get(key)
    if (existing) throw new OperationError('INVALID_CONFIG',
      `Conflicting email overrides for "${key}" from ${[existing.source, source].sort().join(' and ')}.`)
    index.set(key, contribution)
  }
  return (type: string, locale?: string) => {
    const exact = locale && canonical(locale)
    if (exact) {
      const match = index.get(type + '/' + exact) ?? index.get(type + '/' + exact.split('-')[0])
      if (match) return match.override.email
    }
    return index.get(type + '/')?.override.email ?? definitions.get(type)?.email
  }
}
