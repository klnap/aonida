/** Only standalone offline runs may omit the disposable delivery service. */
export function mailpitSettings(skip: (reason: string) => never) {
  const host = process.env.MAILPIT_SMTP_HOST?.trim()
  const api = process.env.MAILPIT_API_URL?.trim()
  if (host && api) return { host, api }
  const reason = 'Mailpit delivery requires MAILPIT_SMTP_HOST and MAILPIT_API_URL'
  if (process.env.AONIDA_REQUIRE_MAILPIT === '1') throw new Error(reason)
  return skip(reason)
}
