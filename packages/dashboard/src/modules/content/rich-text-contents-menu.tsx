import { Icon } from '../../components/ui/icon.js'
import { icons } from '../../components/icons.js'
import { Button as IconButton } from '../../components/ui/button.js'
import { DropdownMenu } from "../../components/ui/dropdown-menu.js"
import { Tooltip } from "../../components/ui/tooltip.js"
import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import type { TableOfContentsItem } from '@aonida/backend/browser'

const indent = ['ps-2', 'ps-5', 'ps-8', 'ps-11', 'ps-14', 'ps-17']

export function RichTextContentsMenu({ items, onNavigate, onOpenChange }: {
  readonly items: readonly TableOfContentsItem[]
  readonly onNavigate: (id: string) => boolean
  readonly onOpenChange?: (open: boolean) => void
}) {
  const { t } = useTranslation('dashboard')
  const picked = useRef<string | undefined>(undefined)
  const label = t('editor.richText.tableOfContents')
  const shallowest = items.reduce((minimum, item) => Math.min(minimum, item.level), 6)

  return <DropdownMenu {...(onOpenChange ? { onOpenChange } : {})}>
    <Tooltip content={label}>
      <DropdownMenu.Trigger asChild>
        <IconButton type="button" size="icon-sm" variant="ghost" aria-label={label}><Icon icon={icons.editor.outline} /></IconButton>
      </DropdownMenu.Trigger>
    </Tooltip>
    <DropdownMenu.Content align="start" className="max-h-[min(50dvh,var(--available-height))] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto p-1.5 [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" aria-label={label}
      onCloseAutoFocus={event => {
        if (picked.current && onNavigate(picked.current)) event.preventDefault()
        picked.current = undefined
      }}>
      <DropdownMenu.Group>
        <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{label}</DropdownMenu.Label>
        {items.length === 0 && <DropdownMenu.Item disabled>{t('editor.richText.noHeadings')}</DropdownMenu.Item>}
        {items.map(item => <DropdownMenu.Item key={item.id} textValue={item.text}
          aria-label={t('editor.richText.contentsHeading', { level: item.level, text: item.text })}
          className={indent[item.level - shallowest]} onSelect={() => { picked.current = item.id }}>
          <Icon icon={icons.content.heading} />
          <span className="min-w-0 wrap-anywhere">{item.text}</span>
        </DropdownMenu.Item>)}
      </DropdownMenu.Group>
    </DropdownMenu.Content>
  </DropdownMenu>
}
