import { Kbd, KbdGroup } from './ui/kbd.js'
import { detectPlatform, useDefaultHotkeysOptions, useFormatForDisplay } from '@tanstack/react-hotkeys'
import { useTranslation } from 'react-i18next'
import type { CommandBarShortcut, DashboardShortcut } from '../core/extensions/dashboard-actions.js'

export function Shortcut({ shortcut, commandBarShortcut, className }: {
  shortcut?: DashboardShortcut | undefined
  commandBarShortcut?: CommandBarShortcut | 'P' | 'ArrowDown' | 'ArrowUp' | 'Enter' | undefined
  className?: string
}) {
  const { t, i18n } = useTranslation('dashboard')
  const format = useFormatForDisplay()
  const platform = useDefaultHotkeysOptions().platform ?? detectPlatform()
  const mac = platform === 'mac'
  const steps = typeof shortcut === 'string' ? [shortcut] : shortcut ?? (commandBarShortcut ? [commandBarShortcut] : [])
  if (!steps.length) return null
  const descriptions = steps.map(step => {
    const keys = (shortcut ? format(step, { parts: true, useSymbols: false }) : [step]).map(key => {
      if (key === 'Cmd' || key === 'Command') return t('productivity.keyCommand')
      if (key === 'Ctrl' || key === 'Control') return t('productivity.keyControl')
      if (key === 'Alt' || key === 'Option') return t('productivity.keyAlt')
      if (key === 'Shift') return t('productivity.keyShift')
      if (key === 'Enter' || key === 'Return') return t('productivity.keyEnter')
      if (key === 'Escape' || key === 'Esc') return t('productivity.keyEscape')
      if (key === 'ArrowDown') return t('productivity.arrowDown')
      if (key === 'ArrowUp') return t('productivity.arrowUp')
      return key
    })
    const list = new Intl.ListFormat(i18n.language, { style: 'long', type: 'conjunction' }).format(keys)
    return keys.length > 1 ? t('productivity.shortcutTogether', { keys: list }) : list
  })
  const label = t('productivity.shortcutPress', { keys: descriptions.reduce((previous, next) => previous ? t('productivity.shortcutNext', { previous, next }) : next, '') })
  return <KbdGroup role="img" className={className ?? 'flex shrink-0 flex-wrap items-center justify-end gap-1'} aria-label={label}>
    {steps.flatMap((step, index) => (shortcut ? format(step, { parts: true, useSymbols: mac }) : [step === 'Escape' ? t('productivity.escapeKey') : step === 'ArrowDown' ? '↓' : step === 'ArrowUp' ? '↑' : step === 'Enter' ? '↵' : step])
      .map((key, keyIndex) => <Kbd key={index + ':' + keyIndex} aria-hidden="true">{key}</Kbd>))}
  </KbdGroup>
}
