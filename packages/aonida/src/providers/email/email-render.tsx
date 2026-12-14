import { render, toPlainText } from 'react-email'
import type { ReactElement } from 'react'

/** Render framework-independent React email content for the configured delivery adapter. */
export async function renderReactEmail(react: ReactElement): Promise<{ html: string; text: string }> {
  const html = await render(react)
  const text = toPlainText(html)
  if (!html.trim() || !text.trim()) throw new TypeError('React Email rendered an empty message.')
  return { html, text }
}
