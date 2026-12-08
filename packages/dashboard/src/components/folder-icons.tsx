// Folder illustrations from @medusajs/icons 2.23.1.
// Copyright (c) 2021 Medusajs. MIT License, see ../assets/MEDUSA-LICENSE.txt.
import { useId } from 'react'
import type { ComponentProps } from 'react'
import { cn } from 'cn'

const closedFolder = {
  back: 'M13.935 11.183a2.32 2.32 0 0 1-2.318 2.319H3.383a2.32 2.32 0 0 1-2.318-2.319V3.817a2.32 2.32 0 0 1 2.318-2.319h1.691c.704 0 1.368.32 1.808.867l.348.433h4.387a2.32 2.32 0 0 1 2.318 2.319z',
  border: 'M3.383 1.748h1.69c.55 0 1.073.218 1.458.6l.156.174.348.432a.25.25 0 0 0 .195.094h4.387c1.142 0 2.068.926 2.068 2.069v6.066a2.07 2.07 0 0 1-2.068 2.068H3.383a2.07 2.07 0 0 1-2.068-2.068V3.817c0-1.143.926-2.069 2.068-2.069',
  front: 'M1.065 7.283a2.32 2.32 0 0 1 2.318-2.318h8.234a2.32 2.32 0 0 1 2.318 2.318v3.9a2.32 2.32 0 0 1-2.318 2.318H3.383a2.32 2.32 0 0 1-2.318-2.318z',
  backTop: 1.498,
  backBottom: 13.502,
  frontTop: 4.965,
  frontBottom: 13.501,
  filter: { x: 1.065, y: 4.965, width: 12.87, height: 8.537 },
}

const openFolder = {
  back: 'M13.935 11.15a2.32 2.32 0 0 1-2.318 2.32H3.383a2.32 2.32 0 0 1-2.318-2.32V3.785a2.32 2.32 0 0 1 2.318-2.318h1.691c.704 0 1.368.319 1.808.867l.348.433h4.387a2.32 2.32 0 0 1 2.318 2.318z',
  border: 'M3.383 1.716h1.69c.55 0 1.073.218 1.458.6l.156.173.348.433a.25.25 0 0 0 .195.094h4.387c1.142 0 2.068.926 2.068 2.068v6.067a2.07 2.07 0 0 1-2.068 2.068H3.383a2.07 2.07 0 0 1-2.068-2.068V3.783c0-1.142.926-2.068 2.068-2.068',
  front: 'M2.041 5.734h10.917a1.95 1.95 0 0 1 1.884 2.452l-.955 3.578a2.38 2.38 0 0 1-2.302 1.77h-8.17a2.38 2.38 0 0 1-2.303-1.77L.158 8.186A1.95 1.95 0 0 1 2.04 5.734z',
  backTop: 1.466,
  backBottom: 13.469,
  frontTop: 5.734,
  frontBottom: 13.534,
  filter: { x: 0.091, y: 5.734, width: 14.817, height: 7.8 },
}

const alphaMatrix = '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0'
type FolderIconProps = ComponentProps<'svg'>

function FolderIllustration({ className, open, ...props }: FolderIconProps & { open: boolean }) {
  const instance = useId().replace(/[^a-zA-Z0-9-]/g, character => `_${character.charCodeAt(0).toString(16)}_`)
  const backGradient = `folder-${instance}-back`
  const frontGradient = `folder-${instance}-front`
  const shadow = `folder-${instance}-shadow`
  const clip = `folder-${instance}-clip`
  const artwork = open ? openFolder : closedFolder
  const fillRule = open ? 'evenodd' : undefined

  return <svg xmlns="http://www.w3.org/2000/svg" width={28} height={28} viewBox="0 0 15 15" fill="none"
    {...props} className={cn('size-7 shrink-0', className)}>
    <g clipPath={open ? `url(#${clip})` : undefined}>
      <path d={artwork.back} fill="#60A5FA" fillRule="evenodd" clipRule="evenodd" />
      <path d={artwork.back} fill={`url(#${backGradient})`} fillOpacity={0.15} fillRule="evenodd" clipRule="evenodd" />
      <path d={artwork.border} stroke="#000" strokeLinecap="round" strokeLinejoin="round" strokeOpacity={0.15} strokeWidth={0.5} />
      <g filter={`url(#${shadow})`} fillRule={fillRule} clipRule={fillRule}>
        <path d={artwork.front} fill="#60A5FA" />
        <path d={artwork.front} fill={`url(#${frontGradient})`} fillOpacity={0.2} />
      </g>
    </g>
    <defs>
      <linearGradient id={backGradient} x1={7.5} x2={7.5} y1={artwork.backTop} y2={artwork.backBottom} gradientUnits="userSpaceOnUse">
        <stop />
        <stop offset={1} stopOpacity={0} />
      </linearGradient>
      <linearGradient id={frontGradient} x1={7.5} x2={7.5} y1={artwork.frontTop} y2={artwork.frontBottom} gradientUnits="userSpaceOnUse">
        <stop stopColor="#fff" />
        <stop offset={1} stopColor="#fff" stopOpacity={0} />
      </linearGradient>
      {open && <clipPath id={clip}><path fill="#fff" d="M0 0h15v15H0z" /></clipPath>}
      <filter id={shadow} {...artwork.filter} colorInterpolationFilters="sRGB" filterUnits="userSpaceOnUse">
        <feFlood floodOpacity={0} result="BackgroundImageFix" />
        <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
        <feColorMatrix in="SourceAlpha" result="hardAlpha" values={alphaMatrix} />
        <feOffset dy={-0.5} />
        <feComposite in2="hardAlpha" k2={-1} k3={1} operator="arithmetic" />
        <feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.15 0" />
        <feBlend in2="shape" result="lowerInnerShadow" />
        <feColorMatrix in="SourceAlpha" result="hardAlpha" values={alphaMatrix} />
        <feOffset dy={0.5} />
        <feComposite in2="hardAlpha" k2={-1} k3={1} operator="arithmetic" />
        <feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 0.2 0" />
        <feBlend in2="lowerInnerShadow" />
      </filter>
    </defs>
  </svg>
}

export function FolderIcon(props: FolderIconProps) {
  return <FolderIllustration {...props} open={false} />
}

export function FolderOpenIcon(props: FolderIconProps) {
  return <FolderIllustration {...props} open />
}
