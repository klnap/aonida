import { useAppForm, useField } from '../models/form-hooks.js'
import { Icon } from '../components/ui/icon.js'
import { toast } from 'sonner'
import { Accordion } from '../components/ui/accordion.js'
import { Tabs } from '../components/ui/tabs.js'
import { useRef, useState } from 'react'
import { Button } from '../components/ui/button.js'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '../components/ui/command.js'
import { Input } from '../components/ui/input.js'
import { DropdownMenu } from '../components/ui/dropdown-menu.js'
import { Popover } from '../components/ui/popover.js'
import { Container } from '../components/ui/surface.js'
import { Heading } from '../components/ui/typography.js'
import { Text } from '../components/ui/typography.js'
import { useTranslation } from 'react-i18next'
import { Drawer } from '../components/ui/drawer.js'
import { Dialog, DialogBody, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '../components/ui/dialog.js'
import { icons } from '../components/icons.js'
import { NavigationRail, NavigationTree } from '../layouts/navigation-tree.js'
import { useDashboardToast } from '../components/dashboard-toast.js'
import { useDashboardPrompt } from '../components/dashboard-prompt.js'
import { message } from '../i18n/errors.js'

function NavigationExample() {
  const { t } = useTranslation('dashboard')
  const [section, setSection] = useState('editorial')
  const [current, setCurrent] = useState('articles')
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({})
  const article = {
    id: 'articles', label: t('developer.uiPlayground.interactions.navigationArticles'), icon: icons.content.document,
    current: current === 'articles', onNavigate: () => setCurrent('articles'), children: [],
  }
  const editorial = section === 'editorial'
  return <Container className="grid gap-3">
    <Heading level="h2">{t('developer.uiPlayground.interactions.sidebarNavigation')}</Heading>
    <div className="flex min-w-0 overflow-hidden rounded-md border border-ui-border-base">
      <NavigationRail label={t('navigation.sections')} items={[
        { id: 'editorial', label: t('developer.uiPlayground.interactions.navigationEditorial'), icon: icons.content.document, current: editorial,
          onNavigate: () => { setSection('editorial'); setCurrent('articles') } },
        { id: 'library', label: t('navigation.media'), icon: icons.navigation.media, current: !editorial,
          onNavigate: () => { setSection('library'); setCurrent('media') } },
      ]} />
      <nav aria-label={t('navigation.primary')} className="min-w-0 flex-1 p-2">
        <NavigationTree rows={editorial ? [{
          ...article, activeDescendant: current === 'categories',
          expandLabel: t('navigation.expandGroup', { label: article.label }), collapseLabel: t('navigation.collapseGroup', { label: article.label }),
          children: [{ id: 'categories', label: t('developer.uiPlayground.interactions.navigationCategories'), icon: icons.content.collection,
            current: current === 'categories', onNavigate: () => setCurrent('categories'), children: [] }],
        }] : [{
          id: 'media', label: t('navigation.media'), collapsible: false, icon: icons.navigation.media,
          current: current === 'media', onNavigate: () => setCurrent('media'), children: [],
        }, article]} expanded={expanded} onToggle={(id, value) => setExpanded(previous => ({ ...previous, [id]: value }))} />
      </nav>
    </div>
  </Container>
}

export function PlaygroundNavigation() {
  const { t } = useTranslation('dashboard')
  const [step, setStep] = useState('details')
  const [expandedStep, setExpandedStep] = useState('details')
  const navigationForm = useAppForm({ defaultValues: { name: '', accordionName: '' } })
  const nameField = useField({ form: navigationForm, name: 'name' })
  const name = nameField.state.value
  const accordionNameField = useField({ form: navigationForm, name: 'accordionName' })
  const accordionName = accordionNameField.state.value
  const [completedStep, setCompletedStep] = useState(-1)
  const [completedSection, setCompletedSection] = useState(-1)
  const steps = ['details', 'content', 'review'] as const
  const nextStep = () => {
    const index = steps.indexOf(step as typeof steps[number])
    setCompletedStep(previous => Math.max(previous, index))
    setStep(steps[Math.min(index + 1, steps.length - 1)]!)
  }

  return <div className="grid gap-6">
    <NavigationExample />
    <Container className="grid min-w-0 gap-4 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{t('developer.uiPlayground.interactions.progressTabs')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.progressTabsDescription')}</Text></div>
      <Tabs value={step} onValueChange={setStep}>
        <Tabs.List className="w-full overflow-x-auto [&>*]:flex-1 [&>*]:shrink-0">
          {steps.map((value, index) => <Tabs.Trigger key={value} value={value} disabled={index > completedStep + 1}>
            {t(`developer.uiPlayground.interactions.steps.${value}`)}
          </Tabs.Trigger>)}
        </Tabs.List>
        <div className="border-b border-ui-border-base p-4">
          <Tabs.Content value="details" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.detailsTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.detailsDescription')}</Text>
            <label className="grid max-w-md gap-1.5 text-sm"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={name} onChange={event => nameField.handleChange(event.target.value)} placeholder={t('developer.uiPlayground.interactions.homepageQuery')} /></label>
          </Tabs.Content>
          <Tabs.Content value="content" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.contentTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.contentDescription')}</Text>
            <code className="w-fit max-w-full whitespace-normal">{`{ model: 'articles', select: { title: true } }`}</code>
          </Tabs.Content>
          <Tabs.Content value="review" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.reviewTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.reviewDescription')}</Text><Text size="small">{name}</Text>
          </Tabs.Content>
        </div>
        <div className="flex justify-end gap-2 pt-3">
          <Button type="button" variant="secondary" disabled={step === 'details'} onClick={() => setStep(steps[Math.max(steps.indexOf(step as typeof steps[number]) - 1, 0)]!)}>{t('developer.uiPlayground.interactions.back')}</Button>
          {step === 'review'
            ? <Button type="button" onClick={() => { setCompletedStep(2); toast.success(t('developer.uiPlayground.interactions.workflowComplete')) }}>{t('developer.uiPlayground.interactions.finish')}</Button>
            : <Button type="button" disabled={step === 'details' && !name.trim()} onClick={nextStep}>{t('developer.uiPlayground.interactions.continue')}</Button>}
        </div>
      </Tabs>
    </Container>

    <Container className="grid min-w-0 gap-4 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{t('developer.uiPlayground.interactions.progressAccordion')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.progressAccordionDescription')}</Text></div>
      <Accordion.Root value={expandedStep ? [expandedStep] : []} onValueChange={value => setExpandedStep(String(value[0] ?? ''))}>
        {steps.map((value, index) => <Accordion.Item key={value} value={value}>
          <Accordion.Header><Accordion.Trigger className="w-full border-b border-ui-border-base py-2 text-start focus-visible:ring-3 focus-visible:ring-ui-border-interactive/30">{t(`developer.uiPlayground.interactions.steps.${value}`)}</Accordion.Trigger></Accordion.Header>
          <Accordion.Panel className="grid gap-3 pb-4">
            <Text size="small" className="text-ui-fg-subtle">{t(`developer.uiPlayground.interactions.accordion.${value}`)}</Text>
            {value === 'details' && <Input aria-label={t('developer.uiPlayground.interactions.queryName')} value={accordionName} onChange={event => accordionNameField.handleChange(event.target.value)} placeholder={t('developer.uiPlayground.interactions.homepageQuery')} />}
            {value === 'content' && <code className="w-fit max-w-full whitespace-normal">{`{ operation: 'find', model: 'articles' }`}</code>}
            <Button type="button" className="justify-self-start" variant="secondary" disabled={(value === 'details' && !accordionName.trim()) || index > completedSection + 1}
              onClick={() => {
                setCompletedSection(previous => Math.max(previous, index))
                setExpandedStep(steps[index + 1] ?? '')
                if (value === 'review') toast.success(t('developer.uiPlayground.interactions.workflowComplete'))
              }}>{t(value === 'review' ? 'developer.uiPlayground.interactions.finish' : 'developer.uiPlayground.interactions.continue')}</Button>
          </Accordion.Panel>
        </Accordion.Item>)}
      </Accordion.Root>
    </Container>
  </div>
}

const sampleCommand = 'bun run dev'
const sampleQuery = "{ model: 'articles', select: { title: true } }"

export function PlaygroundOverlays() {
  const { t } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const ask = useDashboardPrompt()
  const [name, setName] = useState<string>()
  const overlayForm = useAppForm({ defaultValues: { input: '', copies: 1 } })
  const inputField = useField({ form: overlayForm, name: 'input' })
  const input = inputField.state.value
  const copiesField = useField({ form: overlayForm, name: 'copies' })
  const copies = copiesField.state.value
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const menuOpener = useRef<HTMLButtonElement>(null)
  const openPromptFromMenu = useRef(false)
  const queryName = name ?? t('developer.uiPlayground.interactions.homepageQuery')
  const startEditing = (open: boolean, setOpen: (open: boolean) => void) => {
    if (open) inputField.handleChange(queryName)
    setOpen(open)
  }
  const save = (setOpen: (open: boolean) => void) => {
    if (!input.trim()) return
    setName(input.trim())
    setOpen(false)
    toast.success(t('developer.uiPlayground.interactions.optionsApplied'))
  }
  const deleteCopy = async () => {
    const accepted = await ask(translate => ({
      title: translate('developer.uiPlayground.interactions.deletePromptTitle'),
      description: translate('developer.uiPlayground.interactions.deletePromptDescription'),
      confirmText: translate('developer.uiPlayground.interactions.deleteQuery'), confirmIcon: icons.action.delete,
      cancelText: translate('developer.uiPlayground.interactions.cancel'),
      variant: 'danger',
    }))
    if (accepted) copiesField.handleChange(previous => Math.max(0, previous - 1))
  }

  return <>
    <Container className="grid gap-4 p-4 sm:p-6">
      <div className="grid gap-1">
        <Heading level="h2">{t('developer.uiPlayground.interactions.menusAndCommands')}</Heading>
        <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.menusDescription')}</Text>
      </div>
      <Text size="small">{queryName} · {t('developer.uiPlayground.interactions.fixtureCount', { count: copies })}</Text>
      <div className="flex flex-wrap items-center gap-2">
        <DropdownMenu>
          <DropdownMenu.Trigger asChild><Button type="button" ref={menuOpener} variant="secondary"><Icon icon={icons.control.menu} />{t('developer.uiPlayground.interactions.actions')}</Button></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" onCloseAutoFocus={event => {
            if (!openPromptFromMenu.current) return
            event.preventDefault()
            openPromptFromMenu.current = false
            menuOpener.current?.focus({ preventScroll: true })
            void deleteCopy()
          }}>
            <DropdownMenu.Group>
              <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('developer.uiPlayground.interactions.queryActions')}</DropdownMenu.Label>
              <DropdownMenu.Item onSelect={() => {
                void navigator.clipboard.writeText(sampleQuery)
                  .then(() => dashboardToast.success(message('developer.uiPlayground.interactions.queryCopied')))
                  .catch(() => dashboardToast.error(message('developer.uiPlayground.interactions.copyFailed')))
              }}><Icon icon={icons.action.copy} />{t('developer.uiPlayground.interactions.copyQuery')}</DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => copiesField.handleChange(previous => previous + 1)}><Icon icon={icons.action.duplicate} />{t('developer.uiPlayground.interactions.duplicateQuery')}</DropdownMenu.Item>
              {copies > 0 && <>
                <DropdownMenu.Separator />
                <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => { openPromptFromMenu.current = true }}><Icon icon={icons.action.delete} />{t('developer.uiPlayground.interactions.deleteQuery')}</DropdownMenu.Item>
              </>}
            </DropdownMenu.Group>
          </DropdownMenu.Content>
        </DropdownMenu>
        <Popover open={popoverOpen} onOpenChange={open => startEditing(open, setPopoverOpen)}>
          <Popover.Trigger asChild><Button type="button" variant="secondary">{t('developer.uiPlayground.interactions.openPopover')}</Button></Popover.Trigger>
          <Popover.Content align="start" className="grid w-72 max-w-[calc(100vw-2rem)] gap-3">
            <div className="grid gap-1"><Heading level="h3">{t('developer.uiPlayground.interactions.queryOptions')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.popoverDescription')}</Text></div>
            <label className="grid gap-1.5 text-sm"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={input} onChange={event => inputField.handleChange(event.target.value)} /></label>
            <Button type="button" size="sm" disabled={!input.trim()} onClick={() => save(setPopoverOpen)}>{t('developer.uiPlayground.interactions.apply')}</Button>
          </Popover.Content>
        </Popover>
        <Drawer open={drawerOpen} onOpenChange={open => startEditing(open, setDrawerOpen)}>
          <Drawer.Trigger render={<Button type="button" variant="secondary">{t('developer.uiPlayground.interactions.openDrawer')}</Button>} />
          <Drawer.Content>
            <Drawer.Header><Drawer.Title>{t('developer.uiPlayground.interactions.drawerTitle')}</Drawer.Title></Drawer.Header>
            <Drawer.Body className="grid content-start gap-4">
              <Drawer.Description>{t('developer.uiPlayground.interactions.drawerDescription')}</Drawer.Description>
              <Text size="small">{t('developer.uiPlayground.interactions.drawerBody')}</Text>
              <label className="grid gap-1.5 text-sm"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={input} onChange={event => inputField.handleChange(event.target.value)} /></label>
              <div className="flex flex-wrap gap-2">
                <Drawer>
                  <Drawer.Trigger render={<Button type="button" variant="secondary">{t('developer.uiPlayground.interactions.openNestedDrawer')}</Button>} />
                  <Drawer.Content>
                    <Drawer.Header><Drawer.Title>{t('developer.uiPlayground.interactions.nestedDrawerTitle')}</Drawer.Title></Drawer.Header>
                    <Drawer.Body><Drawer.Description>{t('developer.uiPlayground.interactions.nestedDrawerBody')}</Drawer.Description></Drawer.Body>
                  </Drawer.Content>
                </Drawer>
                <Dialog>
                  <DialogTrigger render={<Button type="button" variant="secondary" />}>{t('developer.uiPlayground.interactions.openDialog')}</DialogTrigger>
                  <DialogContent>
                    <DialogHeader><DialogTitle>{t('developer.uiPlayground.interactions.queryOptions')}</DialogTitle></DialogHeader>
                    <DialogBody><DialogDescription>{t('developer.uiPlayground.interactions.popoverDescription')}</DialogDescription></DialogBody>
                    <DialogFooter><DialogClose render={<Button type="button" variant="secondary" />}>{t('common.actions.close')}</DialogClose></DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            </Drawer.Body>
            <Drawer.Footer><Drawer.Close render={<Button type="button" variant="secondary">{t('developer.uiPlayground.interactions.close')}</Button>} /><Button type="button" disabled={!input.trim()} onClick={() => save(setDrawerOpen)}><Icon icon={icons.action.save} />{t('common.actions.saveChanges')}</Button></Drawer.Footer>
          </Drawer.Content>
        </Drawer>
        <Button type="button" variant="secondary" onClick={() => toast.success(t('developer.uiPlayground.interactions.toastSuccess'))}>{t('developer.uiPlayground.interactions.showToast')}</Button>
      </div>
    </Container>
    <Container className="grid gap-4 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{t('developer.uiPlayground.interactions.command')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.commandDescription')}</Text></div>
      <Command label={t('developer.uiPlayground.interactions.command')} className="max-w-xl border border-ui-border-base">
        <div className="border-b border-ui-border-base px-3 py-2">
          <CommandInput aria-label={t('productivity.searchActions')} />
        </div>
        <CommandList className="p-1">
          <CommandEmpty>{t('productivity.noMatches')}</CommandEmpty>
          <CommandItem className="cursor-pointer" onSelect={() => void navigator.clipboard.writeText(sampleCommand)
            .catch(() => dashboardToast.error(message('developer.uiPlayground.interactions.copyFailed')))}>
            {t('developer.uiPlayground.interactions.copyCommand')} <code className="ms-auto text-ui-fg-subtle">{sampleCommand}</code>
          </CommandItem>
        </CommandList>
      </Command>
    </Container>
  </>
}
