import type { PresentationConfig } from './index.js'

export function recognizePresentationUrl(models: PresentationConfig['models'], url: string, locale?: string) {
  const pathname = new URL(url, 'https://presentation.invalid').pathname.split('/').slice(1)
  for (const [model, route] of Object.entries(models)) {
    const templates = typeof route === 'string' ? [route] : [...new Set([route[locale ?? ''], ...Object.values(route)])]
    for (const template of templates) {
      if (!template) continue
      const segments = template.split('/').slice(1)
      if (segments.length !== pathname.length) continue
      const params: Record<string, string> = {}
      let matches = true
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index] ?? ''
        const actual = pathname[index] ?? ''
        const parameter = /^\[([^\]]+)\]$/.exec(segment)
        if (parameter) { try { params[parameter[1] ?? ''] = decodeURIComponent(actual) } catch { matches = false; break } }
        else if (segment !== actual) { matches = false; break }
      }
      if (matches) return { model, params }
    }
  }
  return undefined
}
