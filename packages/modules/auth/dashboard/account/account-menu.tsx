import { useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'
import { useBootstrap, useDashboardClient } from 'aonida/dashboard/api/dashboard-queries.js'
import { dashboardRoutes } from 'aonida/dashboard/navigation/dashboard-routes.js'
import { dashboardLanguageLabel, saveDashboardLanguage } from 'aonida/dashboard/i18n/runtime.js'
import { useShellControls } from 'aonida/dashboard/layouts/shell-controls.js'
import { Icon } from 'aonida/dashboard/components/ui/icon.js'
import { icons as dashboardIcons } from 'aonida/dashboard/components/icons.js'
import { DropdownMenu } from 'aonida/dashboard/components/ui/dropdown-menu.js'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from 'aonida/dashboard/components/ui/sidebar.js'
import { Text } from 'aonida/dashboard/components/ui/typography.js'
import { Avatar } from 'aonida/ui'

// Adapted from Medusa v2.23.1 UserBadge, UserItem and ThemeToggle.
// Copyright (c) 2021 Medusajs. MIT License, see MEDUSA-LICENSE.txt.
export function AccountMenu() {
  const { theme, onThemeChange, shortcuts, launch, developerUI, openQueries, openLayout, languages } = useShellControls()
  const { t, i18n } = useTranslation('dashboard')
  const client = useDashboardClient()
  const accountData = useBootstrap().data
  const avatar = accountData?.teamActivity?.find(person => person.id === accountData.workspaceIdentity)?.avatar
  const accountName = accountData?.authentication?.account?.name ?? t('preferences.localEditor')
  const trigger = useRef<HTMLButtonElement>(null)
  const pending = useRef<'shortcuts' | 'query' | 'layout' | undefined>(undefined)
  const accountMenuClass = 'p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5 [&_[role^=menuitem]]:text-[13px]'
  return <DropdownMenu>
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton className="h-10 gap-2.5 py-0 ps-1 rtl:has-[>svg:last-child]:pr-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-1!"
          tooltip={accountName} render={<DropdownMenu.Trigger ref={trigger} />}>
          <Avatar className="size-7 group-data-[collapsible=icon]:size-6" fallback={accountName.slice(0, 2)} src={avatar ? client.avatarURL(avatar) : undefined} />
          <Text as="span" size="xsmall" leading="compact" className="min-w-0 flex-1 truncate text-start group-data-[collapsible=icon]:sr-only">{accountName}</Text>
          <Icon icon={dashboardIcons.control.selector} className="pointer-events-none ms-auto text-ui-fg-subtle group-data-[collapsible=icon]:hidden" />
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
    <DropdownMenu.Content finalFocus={trigger} side="top" align="end" className={accountMenuClass + " w-(--anchor-width) min-w-32"}
      onCloseAutoFocus={event => {
        const action = pending.current
        pending.current = undefined
        const opener = trigger.current
        const open = action === 'layout' && openLayout ? () => openLayout(opener)
          : action === 'query' ? openQueries : action === 'shortcuts' ? () => shortcuts.run() : undefined
        if (!open) return
        event.preventDefault()
        opener?.focus({ preventScroll: true })
        if (launch) launch(open)
        else open()
      }}>
      <div className="flex items-center gap-x-3 overflow-hidden px-2 py-1">
        <Avatar size="small" fallback={accountName.slice(0, 2)} aria-hidden={true} src={avatar ? client.avatarURL(avatar) : undefined} />
        <div className="min-w-0">
          <Text size="small" leading="compact" className="truncate text-[13px]">{accountName}</Text>
        </div>
      </div>
      <DropdownMenu.Separator />
      <DropdownMenu.Item asChild><Link to={dashboardRoutes.model} params={{ model: 'account' }}><Icon icon={dashboardIcons.navigation.account} />{t('account.title')}</Link></DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => { void client.signOut().catch(() => undefined).then(() => window.dispatchEvent(new Event('aonida-auth-required'))) }}><Icon icon={dashboardIcons.action.logout} />{t('auth.signOut')}</DropdownMenu.Item>
      <DropdownMenu.Separator />
      {openLayout && <DropdownMenu.Item onSelect={() => { pending.current = 'layout' }}>
        <Icon icon={dashboardIcons.control.sidebar} />
        {t('navigation.layout.customizeSidebar')}
      </DropdownMenu.Item>}
      <DropdownMenu.Item onSelect={() => { pending.current = 'shortcuts' }}>
        {shortcuts.icon && <Icon icon={shortcuts.icon} />}{shortcuts.label}
      </DropdownMenu.Item>
      {(developerUI || openQueries) && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger><Icon icon={dashboardIcons.navigation.developer} />{t('developer.menu')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          {developerUI && <DropdownMenu.Item asChild><Link to={dashboardRoutes.playground}><Icon icon={dashboardIcons.navigation.playground} />{t('navigation.playground')}</Link></DropdownMenu.Item>}
          {openQueries && <DropdownMenu.Item onSelect={() => { pending.current = 'query' }}><Icon icon={dashboardIcons.navigation.query} />{t('developer.queryPlayground.title')}</DropdownMenu.Item>}
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
      <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger>
          <Icon icon={dashboardIcons.navigation.theme} />{t('preferences.theme')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          <DropdownMenu.RadioGroup value={theme}>
            {([['system', t('preferences.system')], ['light', t('preferences.light')], ['dark', t('preferences.dark')]] as const).map(([value, label]) => {
              const ThemeIcon = dashboardIcons.navigation[value]
              return <DropdownMenu.RadioItem key={value} value={value} onSelect={event => {
                event.preventDefault()
                onThemeChange(value)
              }}><Icon icon={ThemeIcon} />{label}</DropdownMenu.RadioItem>
            })}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>
      {Object.keys(languages).length > 1 && <DropdownMenu.SubMenu>
        <DropdownMenu.SubMenuTrigger><Icon icon={dashboardIcons.localization.language} />{t('preferences.language')}</DropdownMenu.SubMenuTrigger>
        <DropdownMenu.SubMenuContent className={accountMenuClass}>
          <DropdownMenu.RadioGroup value={i18n.language} onValueChange={language => {
            if (Object.hasOwn(languages, language)) saveDashboardLanguage(i18n, client.recoveryEndpoint, language)
          }}>
            {Object.entries(languages).map(([language, metadata]) =>
              <DropdownMenu.RadioItem key={language} value={language} lang={language}><Icon icon={dashboardIcons.localization.language} />{dashboardLanguageLabel(language, metadata)}</DropdownMenu.RadioItem>)}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubMenuContent>
      </DropdownMenu.SubMenu>}
    </DropdownMenu.Content>
  </DropdownMenu>
}
