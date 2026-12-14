import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { MediaCatalogEntry } from '@aonida/modules/browser'
import { mediaKey } from 'aonida/dashboard/api/media-state.js'

/** Lay out bounded catalog pages using known dimensions, without loading images to measure them. */
export function MediaGalleryLayout({ assets, children }: {
  assets: readonly MediaCatalogEntry[]
  children(asset: MediaCatalogEntry): ReactNode
}) {
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(entries => setWidth(entries[0]?.contentRect.width ?? 0))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const rows: { assets: MediaCatalogEntry[]; ratios: number[]; height: number }[] = []
  let pending: MediaCatalogEntry[] = []
  let ratios: number[] = []
  let sum = 0
  const available = Math.max(1, width)
  const gap = 8
  const finish = (last: boolean) => {
    if (!pending.length) return
    const height = Math.min(last ? 200 : 230, Math.max(1, (available - gap * (pending.length - 1)) / sum))
    rows.push({ assets: pending, ratios, height })
    pending = []
    ratios = []
    sum = 0
  }
  for (const asset of assets) {
    const file = asset.kind === 'image' ? asset.file : asset.poster?.file
    const ratio = file?.width && file.height ? Math.min(2, Math.max(0.5, file.width / file.height)) : 1
    pending.push(asset)
    ratios.push(ratio)
    sum += ratio
    if (sum * 200 + gap * (pending.length - 1) >= available) finish(false)
  }
  finish(true)
  return <div ref={container} className="min-w-0 space-y-2">
    {width > 0 && rows.map(row => <div key={mediaKey(row.assets[0]!)} className="flex min-w-0 gap-2" style={{ height: row.height }}>
      {row.assets.map((asset, index) => <div key={mediaKey(asset)} className="min-w-0 shrink-0" style={{ width: row.height * row.ratios[index]! }}>
        {children(asset)}
      </div>)}
    </div>)}
  </div>
}
