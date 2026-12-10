/// <reference types="vite-plus/client" />

import { Icon } from './ui/icon.js'
import { icons } from './icons.js'
import { useState } from 'react'

// Original HatScripts Circle Flags (0f94d537e974943ed747e05f9f2c97b4320f85b4), MIT.
// Inline the bundled artwork so image requests stay independent of Vite's filesystem paths.
const artwork = import.meta.glob<string>('../assets/locale-flags/*.svg', {
  eager: true,
  exhaustive: true,
  import: 'default',
  query: '?inline',
})
const urls = new Map(Object.entries(artwork).map(([path, url]) => [path.slice(-6, -4).toUpperCase(), url]))
export const localeFlagCodes = [...urls.keys()].sort()

export function hasLocaleFlag(flag: string) {
  return urls.has(flag.toUpperCase())
}

export function LocaleFlag({ flag, size = 16 }: { flag?: string | null | undefined; size?: 16 | 18 | 20 }) {
  const [unavailable, setUnavailable] = useState<string>()
  const url = flag ? urls.get(flag.toUpperCase()) : undefined
  const className = size === 16 ? 'size-4 shrink-0' : size === 18 ? 'size-[18px] shrink-0' : 'size-5 shrink-0'
  return url && unavailable !== url
    ? <img src={url} alt="" width={size} height={size} className={className} loading="lazy"
      onError={() => setUnavailable(url)} />
    : <Icon icon={icons.localization.language} size={size} />
}
