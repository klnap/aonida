import { AssetUsagePreview } from '@aonida/modules/media/dashboard/media/media-preview.js'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RichText } from '@aonida/modules/content/rich-text/react'
import { extractTableOfContents, normalizeHeadingAnchors } from '@aonida/modules/browser'
import { RichTextContentsMenu } from './rich-text-contents-menu.js'
import { useRichTextFeatureLoader, useRichTextFeatures } from './rich-text-context.js'
import type { RichTextFeatureDefinition } from '@aonida/modules/browser'

export function RichTextReadOnly({ client, content, featureNames = [] }: { readonly client: DashboardClient; readonly content: unknown; readonly featureNames?: readonly string[] }) {
  const { t } = useTranslation('dashboard')
  const provided = useRichTextFeatures()
  const loader = useRichTextFeatureLoader()
  const [loaded, setLoaded] = useState<readonly RichTextFeatureDefinition[]>()
  const [contentsOpen, setContentsOpen] = useState(false)
  const [error, setError] = useState(false)
  const features = loaded ?? provided
  const containerRef = useRef<HTMLDivElement>(null)
  const missing = featureNames.some(name => name !== 'table' && name !== 'taskList' && name !== 'media' && !features.some(feature => feature.name === name))
  useEffect(() => {
    if (!missing || !loader || loaded) return
    let active = true
    void loader().then(value => { if (active) setLoaded(value) }).catch(() => { if (active) setError(true) })
    return () => { active = false }
  }, [missing, loader, loaded])
  if (missing && !error) return <span className="text-ui-fg-subtle">{t('editor.richText.renderingLoading')}</span>
  if (missing || error) return <span className="grid gap-1 rounded-md border border-ui-fg-error p-3 text-sm text-ui-fg-subtle [&>strong]:text-ui-fg-error" role="status">{t('editor.richText.rendererUnavailable')}</span>
  try {
    const normalized = normalizeHeadingAnchors(content)
    const items = contentsOpen ? extractTableOfContents(normalized) : []
    return <div ref={containerRef} className="wrap-anywhere [&_a]:text-ui-fg-interactive [&_a]:underline [&_ol]:list-decimal [&_ol]:ps-5 [&_ul]:list-disc [&_ul]:ps-5">
      <RichTextContentsMenu items={items} onOpenChange={setContentsOpen} onNavigate={id => {
        const target = containerRef.current?.querySelector<HTMLElement>(`:is(h1,h2,h3,h4,h5,h6)#${CSS.escape(id)}`)
        if (!target) return false
        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
        return document.activeElement === target
      }} />
      {RichText({ data: normalized, features, featureNames, renderMedia: usage => <AssetUsagePreview usage={usage} client={client} /> })}
    </div>
  }
  catch { return <span className="grid gap-1 rounded-md border border-ui-fg-error p-3 text-sm text-ui-fg-subtle [&>strong]:text-ui-fg-error" role="status">{t('editor.richText.renderFailed')}</span> }
}
