import { EmailAction, EmailLayout } from 'aonida/email'
import { Text } from 'react-email'
import { createTranslator, type CatalogDescriptor, type Translator } from 'aonida/i18n'
import { renderReactEmail } from 'aonida/email'
import type { NotificationEmailTemplate, NotificationResource } from './types.js'

class PresentationError extends TypeError {}

type MailCatalog = CatalogDescriptor<string, 'email'>
type Message<T> = { readonly data: T; readonly resource: NotificationResource | null; readonly locale: string }
export interface EmailPresentation {
  readonly subject: string
  readonly preview: string
  readonly body: string
  readonly action?: { readonly label: string; readonly url: string }
  readonly expiry?: string
}

export interface LocalizedEmail<T> {
  readonly owner: string
  readonly present: (input: Message<T>) => EmailPresentation
}

/** Bind the generated server catalog once, but select language separately for every delivery. */
export function localizedEmail<const C extends MailCatalog, T>(
  catalog: C,
  present: (input: Message<T> & { readonly t: Translator<C> }) => EmailPresentation,
): LocalizedEmail<T> {
  if (catalog.channel !== 'email') throw new PresentationError('Expected an email catalog.')
  return Object.freeze({
    owner: catalog.owner,
    present(input: Message<T>) {
      const translate = createTranslator(catalog, input.locale)
      const t: Translator<C> = (key, ...args) => {
        const values = args[0]
        if (values) for (const [name, value] of Object.entries(values)) {
          if (typeof value !== 'string' && !Number.isFinite(value)) throw new PresentationError('Invalid variable ' + name)
        }
        const text = translate(key, ...args)
        if (text === key) throw new PresentationError('Missing translation ' + key)
        const missing = /{{\s*([\w.-]+)/.exec(text)
        if (missing) throw new PresentationError('Missing variable ' + missing[1])
        return text
      }
      return present(Object.freeze({ ...input, t }))
    },
  })
}

function field(name: string, value: string, header = false) {
  if (typeof value !== 'string' || !value.trim() || (header && (value.length > 998 || /[\p{Cc}<>]/u.test(value)))) {
    throw new PresentationError('Invalid ' + name)
  }
  return value
}

/** Server-only preview and delivery share the same validated message and single HTML render. */
export async function renderNotificationEmail<T>(name: string, template: NotificationEmailTemplate<T> | LocalizedEmail<T>,
  input: { readonly data: T; readonly resource: NotificationResource | null; readonly locale?: string; readonly branding?: import('aonida/email').EmailBranding }) {
  let locale = 'en'
  try { locale = Intl.getCanonicalLocales(input.locale ?? 'en')[0] ?? 'en' } catch { /* Invalid profile language uses English. */ }
  const message = Object.freeze({ data: input.data, resource: input.resource, locale })
  try {
    if (!('present' in template)) {
      const subject = field('subject', template.subject(message), true)
      const react = <EmailLayout brand={input.branding} locale={locale} preview={subject} title={subject}>{template.render(message)}</EmailLayout>
      return { subject, ...await renderReactEmail(react) }
    }
    const { subject, preview, body, action, expiry } = template.present(message)
    field('subject', subject, true)
    field('preview', preview, true)
    field('body', body)
    if (expiry !== undefined) field('expiry', expiry)
    if (action !== undefined) {
      if (!action) throw new PresentationError('Invalid action')
      field('action label', action.label)
      if (typeof action.url !== 'string' || !/^https:\/\//i.test(action.url) || /[\s\\]/.test(action.url) || !URL.canParse(action.url))
        throw new PresentationError('Invalid action URL')
      const url = new URL(action.url)
      if (url.username || url.password) throw new PresentationError('Invalid action URL')
    }
    const react = <EmailLayout brand={input.branding} locale={locale} preview={preview} title={subject} body={body}>
      {action && <EmailAction label={action.label} url={action.url} brand={input.branding} />}
      {expiry && <Text style={{ color: '#555b62', fontSize: '14px', lineHeight: '1.5', overflowWrap: 'anywhere' }}>{expiry}</Text>}
    </EmailLayout>
    return { subject, preview, ...await renderReactEmail(react) }
  } catch (error) {
    const detail = error instanceof PresentationError ? error.message : 'Invalid presentation'
    throw new TypeError(name + ': ' + detail)
  }
}
