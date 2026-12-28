import { renderAuthenticationEmail } from '../../packages/modules/auth/email-templates.js'
import type { AuthenticationEmailConfig, AuthenticationEmailKind } from '../../packages/modules/auth/email.js'
import { nativeNotificationTypes } from '../../packages/modules/notifications/builtins.js'
import type { NotificationDefinition, NotificationResource } from '../../packages/modules/notifications/types.js'
import { NotificationRegistry } from '../../packages/modules/notifications/registry.js'
import { renderNotificationEmail } from '../../packages/modules/notifications/localized-email.js'
import type { EmailBranding } from '../../packages/aonida/src/providers/email/branding.js'
import { renderReactEmail } from '../../packages/aonida/src/providers/email/email-render.js'

export type PreviewTemplate = 'invitation' | 'email-otp' | 'comment.mentioned' | 'orders.shipped'
export type PreviewBrand = 'graphite' | 'cobalt'
export type PreviewFixture = 'standard' | 'long-copy' | 'invalid-otp'
export type PreviewButton = 'default' | 'custom'
export type PreviewLocale = 'en' | 'pl'

export interface PreviewCapture {
  readonly id: string
  readonly template: PreviewTemplate
  readonly fixture: PreviewFixture
  readonly brand: PreviewBrand
  readonly button: PreviewButton
  readonly locale: PreviewLocale
  readonly identity: string
  readonly subject: string
  readonly preheader: string
  readonly html?: string
  readonly text?: string
  readonly error?: string
}

const fixedExpiry = '2030-01-02T15:04:05.000Z'
const fixedOtp = '001027'
const inertOrigin = 'https://preview.invalid'

const brands: Record<PreviewBrand, EmailBranding> = {
  graphite: { name: 'Northstar Editorial', theme: { accentColor: '#343a40' } },
  cobalt: { name: 'Northstar Editorial', theme: { accentColor: '#175cd3' } },
}

const copy: Record<PreviewLocale, Partial<Record<AuthenticationEmailKind, Record<string, string>>>> = {
  en: {},
  pl: {
    invitation: { subject: 'Zaproszenie do {{appName}}', preview: 'Przyjmij zaproszenie', title: 'Zaproszenie do {{appName}}', body: 'Dołącz do {{appName}}.', action: 'Przyjmij zaproszenie', expires: 'Zaproszenie wygasa {{expiresAt}}.', footer: 'Jeśli się go nie spodziewasz, zignoruj tę wiadomość.' },
    'email-otp': { subject: 'Kod logowania', preview: 'Jednorazowy kod logowania', title: 'Potwierdź swoją tożsamość', body: 'Użyj tego kodu, aby dokończyć logowanie.', action: 'Kod weryfikacyjny', expires: 'Kod wygaśnie za {{expiresInMinutes}} minut.', footer: 'Nigdy nikomu go nie udostępniaj.' },
  },
}

const shipment: NotificationDefinition = {
  name: 'orders.shipped',
  category: 'orders',
  channels: ['inApp', 'email'] as const,
  messageKey: 'modules.orders.shipped',
  validate: (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && 'order' in value && typeof value.order === 'string',
  email: {
    owner: 'module:email-preview',
    present: ({ data, locale }) => {
      const order = String(data.order)
      const polish = locale === 'pl'
      return {
        subject: polish ? `Zamówienie ${order} zostało wysłane` : `Order ${order} has shipped`,
        preview: polish ? 'Przesyłka jest w drodze' : 'Your shipment is on its way',
        body: polish ? `Twoje fikcyjne zamówienie ${order} jest w drodze.` : `Your fictional order ${order} is on its way.`,
        action: { label: polish ? 'Szczegóły' : 'View order', url: inertOrigin + '/orders/' + order },
      }
    },
  },
}

const developmentRegistry = new NotificationRegistry([
  ...nativeNotificationTypes.map(definition => ({ ...definition, owner: 'inboxNotifications' })),
  { ...shipment, owner: 'email-preview' },
])

const authIdentity: Record<'invitation' | 'email-otp', string> = {
  invitation: 'Auth / InvitationEmail',
  'email-otp': 'Auth / EmailOtpEmail',
}

function selectedCopy(template: 'invitation' | 'email-otp', locale: PreviewLocale, long: boolean) {
  const translated = copy[locale][template] ?? {}
  if (!long) return translated
  const addition = locale === 'pl'
    ? ' Wydanie redakcyjne obejmuje kilka zespołów, długą nazwę organizacji i dodatkowy opis dostępności dla współpracowników.'
    : ' The Northstar Editorial Cooperative for Regional Publications, Independent Journalists, and Community Newsrooms is inviting your team to a long-form accessibility review.'
  return {
    ...translated,
    title: `${translated.title ?? (template === 'invitation' ? 'You are invited to {{appName}}' : 'Verify your identity')}${addition}`,
    body: `${translated.body ?? (template === 'invitation' ? 'You have been invited to join {{appName}}.' : 'Use this code to complete your sign-in.')}${addition}`,
  }
}

function buttonBrand(brand: EmailBranding, button: PreviewButton): EmailBranding {
  if (button === 'default') return brand
  const accentColor = brand.theme?.accentColor ?? '#343a40'
  return { ...brand, theme: { ...brand.theme, button: { backgroundColor: accentColor, foregroundColor: '#ffffff', borderRadius: 18 } } }
}

function longResource(locale: PreviewLocale): NotificationResource {
  return {
    kind: 'document', model: 'northstar-regional-editorial-publications-and-community-newsrooms', id: 'preview-article-001', stage: 'published',
    threadId: 'thread-preview-001', commentId: 'comment-preview-001',
    ...(locale === 'pl' ? { locale: 'pl-PL' } : { locale: 'en-US' }),
  }
}

export async function renderVariant(input: {
  readonly template: PreviewTemplate
  readonly fixture: PreviewFixture
  readonly brand: PreviewBrand
  readonly button: PreviewButton
  readonly locale: PreviewLocale
}): Promise<PreviewCapture> {
  const { template, fixture, brand, button, locale } = input
  const id = [template, fixture, brand, button, locale].join(':')
  const identity = template === 'invitation' || template === 'email-otp'
    ? authIdentity[template]
    : `NotificationRegistry / ${template}`
  try {
    const branding = buttonBrand(brands[brand], button)
    if (template === 'invitation' || template === 'email-otp') {
      const long = fixture === 'long-copy'
      const config: AuthenticationEmailConfig = {
        brandName: 'Northstar Editorial', branding, defaultLocale: locale,
        translations: { [locale]: { [template]: selectedCopy(template, locale, long) } },
      }
      const rendered = template === 'invitation'
        ? await renderAuthenticationEmail(config, {
          kind: 'invitation', to: 'editor@example.test',
          data: { name: long ? 'Alexandra Rivera from Northstar Editorial Cooperative' : 'Alex Rivera',
            url: `${inertOrigin}/accept-invitation#fixture-only`, expiresAt: fixedExpiry },
        })
        : await renderAuthenticationEmail(config, {
          kind: 'email-otp', to: 'editor@example.test',
          data: { otp: fixture === 'invalid-otp' ? '00X027' : fixedOtp, expiresInMinutes: 5 },
        })
      const output = await renderReactEmail(rendered.react)
      const translated = selectedCopy(template, locale, long)
      const fallbackPreview = template === 'invitation' ? 'Accept your invitation' : 'Your sign-in code'
      return {
        id, template, fixture, brand, button, locale, identity,
        subject: rendered.subject,
        preheader: (translated.preview ?? fallbackPreview).replace('{{appName}}', 'Northstar Editorial').replace('{{expiresInMinutes}}', '5'),
        ...output,
      }
    }

    const definition = developmentRegistry.get(template)
    if (!definition?.email) throw new TypeError(`Template ${template} is unavailable.`)
    const long = fixture === 'long-copy'
    const resource = long ? longResource(locale) : null
    const data = template === 'orders.shipped'
      ? { order: long ? 'NORTHSTAR-2026-REGIONAL-COOPERATIVE-001' : 'NORTHSTAR-001' }
      : {}
    if (!definition.validate(data)) throw new TypeError(`Fixture for ${template} failed its registered validator.`)
    const rendered = await renderNotificationEmail(template, definition.email, { data, resource, locale, branding })
    return { id, template, fixture, brand, button, locale, identity, subject: rendered.subject,
      preheader: 'preview' in rendered ? rendered.preview : rendered.subject, html: rendered.html, text: rendered.text }
  } catch (error) {
    return { id, template, fixture, brand, button, locale, identity, subject: '', preheader: '',
      error: error instanceof Error ? error.message : 'The selected preview fixture is invalid.' }
  }
}

export async function buildCaptures(): Promise<readonly PreviewCapture[]> {
  const result: PreviewCapture[] = []
  for (const template of ['invitation', 'email-otp', 'comment.mentioned', 'orders.shipped'] as const)
    for (const fixture of ['standard', 'long-copy', 'invalid-otp'] as const)
      for (const brand of ['graphite', 'cobalt'] as const)
        for (const button of ['default', 'custom'] as const)
          for (const locale of ['en', 'pl'] as const)
            result.push(await renderVariant({ template, fixture, brand, button, locale }))
  return result
}

export function page(captures: readonly PreviewCapture[]) {
  const data = JSON.stringify(captures).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return `<!doctype html>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Aonida email preview</title>
<style>
[hidden]{display:none!important}:root{font:15px/1.5 system-ui,sans-serif;background:#f4f6f8;color:#182230}body{max-width:1180px;margin:0 auto;padding:24px}h1{font-size:1.55rem;margin:0}header{display:flex;align-items:center;justify-content:space-between;margin-bottom:18px}.badge{font-size:.77rem;padding:4px 8px;border:1px solid #98a2b3;border-radius:20px}fieldset{display:flex;flex-wrap:wrap;gap:12px 18px;border:1px solid #cbd5e1;border-radius:12px;padding:14px;background:white}label{display:grid;gap:4px;font-size:.8rem;color:#475467}select{font:inherit;color:#182230;background:#fff;border:1px solid #98a2b3;border-radius:6px;padding:6px 9px}.summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px;margin:14px 0}.card{padding:10px 12px;border:1px solid #d0d5dd;border-radius:9px;background:white;overflow-wrap:anywhere}.card small{display:block;color:#667085}.layout{margin:auto;transition:max-width .15s ease}.layout.phone{max-width:375px}.layout.desktop{max-width:620px}iframe{display:block;width:100%;height:650px;border:1px solid #d0d5dd;border-radius:10px;background:white}.tabs{display:flex;gap:8px;margin:12px 0}.tabs button{padding:7px 12px;border:1px solid #98a2b3;border-radius:7px;background:white;color:#182230;cursor:pointer}.tabs button[aria-pressed=true]{background:#182230;color:white}pre{white-space:pre-wrap;overflow-wrap:anywhere;min-height:320px;padding:16px;background:#fff;color:#182230;border:1px solid #d0d5dd;border-radius:10px}.error{padding:12px;border:1px solid #f04438;background:#fff1f0;color:#912018;border-radius:8px}footer{margin-top:16px;color:#667085;font-size:.8rem}@media(max-width:600px){body{padding:12px}fieldset{gap:9px}.layout.phone{max-width:100%}}
</style>
<header><h1>Aonida email preview</h1><span class="badge">Synthetic fixtures · no delivery</span></header>
<fieldset>
<label>Template<select id="template"><option value="invitation">Invitation</option><option value="email-otp">Sign-in code</option><option value="comment.mentioned">Mention</option><option value="orders.shipped">Shipment</option></select></label>
<label>Fixture<select id="fixture"><option value="standard">Standard</option><option value="long-copy">Long copy</option><option value="invalid-otp">Invalid code diagnostic</option></select></label>
<label>Language<select id="locale"><option value="en">English</option><option value="pl">Polski</option></select></label>
<label>Brand<select id="brand"><option value="graphite">Graphite</option><option value="cobalt">Cobalt</option></select></label>
<label>Button<select id="button"><option value="default">Default</option><option value="custom">Rounded custom</option></select></label>
<label>Viewport<select id="viewport"><option value="desktop">Desktop</option><option value="phone">Phone</option></select></label>
</fieldset>
<div class="summary"><div class="card"><small>Resolved template</small><span id="identity"></span></div><div class="card"><small>Subject</small><span id="subject"></span></div><div class="card"><small>Preheader</small><span id="preheader"></span></div></div>
<div class="tabs"><button id="html-tab" aria-pressed="true">HTML</button><button id="text-tab" aria-pressed="false">Plain text</button></div>
<div id="error" class="error" hidden></div><div id="frame" class="layout desktop"><iframe title="Rendered email preview" sandbox="allow-same-origin"></iframe></div><pre id="plain" hidden></pre>
<footer>All links use preview.invalid and remain inside the sandbox. Change viewport to inspect the same captured render.</footer>
<script type="application/json" id="captures">${data}</script>
<script>
const captures=JSON.parse(document.querySelector('#captures').textContent);const $=id=>document.getElementById(id);const controls=['template','fixture','locale','brand','button'];function show(){const item=captures.find(row=>row.template===$('template').value&&row.fixture===$('fixture').value&&row.locale===$('locale').value&&row.brand===$('brand').value&&row.button===$('button').value);$('identity').textContent=item?.identity||'';$('subject').textContent=item?.subject||'';$('preheader').textContent=item?.preheader||'';$('plain').textContent=item?.text||'';const invalid=!!item?.error;$('error').hidden=!invalid;$('error').textContent=item?.error||'';$('frame').hidden=invalid||$('text-tab').getAttribute('aria-pressed')==='true';$('plain').hidden=invalid||!$('frame').hidden;if(!invalid){const iframe=document.querySelector('iframe');iframe.onload=()=>{for(const link of iframe.contentDocument.querySelectorAll('a'))link.addEventListener('click',event=>event.preventDefault())};iframe.srcdoc=item.html||''}}for(const id of controls)$(id).addEventListener('change',show);$('viewport').addEventListener('change',()=>{$('frame').className='layout '+$('viewport').value});$('html-tab').onclick=()=>{$('html-tab').setAttribute('aria-pressed','true');$('text-tab').setAttribute('aria-pressed','false');show()};$('text-tab').onclick=()=>{$('text-tab').setAttribute('aria-pressed','true');$('html-tab').setAttribute('aria-pressed','false');show()};show();
</script>`
}
