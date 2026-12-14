import { DashboardView } from 'aonida/dashboard/extensions/dashboard-views.js'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { TranslateDocumentControl } from './translation/translation-dialog.js'
import { defineDashboardExtension, type DashboardExtension } from 'aonida/dashboard/extensions/dashboard-actions.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { LocalesSettings } from './localization/locales-settings.js'
import { LocalePicker } from './localization/locale-picker.js'
import { FlagPicker } from './localization/flag-picker.js'
import { suggestLocaleFlag } from './localization/locale-catalogue.js'
const pages = [
  {
  id: 'settings-locales', path: dashboardRoutes.settings, label: 'Localization', labelKey: 'settings.locales.title',
  icon: dashboardIcons.localization.language, component: () => <DashboardView name="LocalesSettings" />, settings: { group: 'general' },
}
] as const
import { useState } from 'react'

function LocalePreview() {
  const [previewCode, setPreviewCode] = useState('pl')
  const [previewFlag, setPreviewFlag] = useState<string | null>(() => suggestLocaleFlag('pl'))
  return <div className="mt-4 grid max-w-xl items-start gap-4 sm:grid-cols-2">
      <LocalePicker code={previewCode} onChange={code => { setPreviewCode(code); setPreviewFlag(suggestLocaleFlag(code)) }} />
      <FlagPicker flag={previewFlag} onChange={setPreviewFlag} />
    </div>
}

const extension: DashboardExtension = defineDashboardExtension({
  id: 'localization',
  modelContributions: { 'localization': { TranslateDocumentControl } },
  pages,
  views: { LocalesSettings, LocalePreview },
})

export default extension
