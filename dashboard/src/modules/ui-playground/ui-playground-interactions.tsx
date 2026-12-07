import { useRef, useState } from 'react'
import { Button, Code, Command, Container, Drawer, DropdownMenu, Heading, Input, Popover, ProgressAccordion, ProgressTabs, Prompt, Text, toast } from '@medusajs/ui'
import { useTranslation } from 'react-i18next'
import { DocumentText, Images, SquaresPlus } from '@medusajs/icons'
import { NavigationRail, NavigationTree } from '../../layouts/navigation-tree.js'
import { useDashboardToast } from '../../components/dashboard-toast.js'
import { message } from '../../i18n/errors.js'

function NavigationExample() {
  const { t } = useTranslation('dashboard')
  const [section, setSection] = useState('editorial')
  const [current, setCurrent] = useState('articles')
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({})
  const article = {
    id: 'articles', label: t('developer.uiPlayground.interactions.navigationArticles'), icon: DocumentText,
    current: current === 'articles', onNavigate: () => setCurrent('articles'), children: [],
  }
  const editorial = section === 'editorial'
  return <Container className="grid gap-3">
    <Heading level="h2">{t('developer.uiPlayground.interactions.sidebarNavigation')}</Heading>
    <div className="flex min-w-0 overflow-hidden rounded-md border border-ui-border-base">
      <NavigationRail label={t('navigation.sections')} items={[
        { id: 'editorial', label: t('developer.uiPlayground.interactions.navigationEditorial'), icon: DocumentText, current: editorial,
          onNavigate: () => { setSection('editorial'); setCurrent('articles') } },
        { id: 'library', label: t('navigation.media'), icon: Images, current: !editorial,
          onNavigate: () => { setSection('library'); setCurrent('media') } },
      ]} />
      <nav aria-label={t('navigation.primary')} className="min-w-0 flex-1 p-2">
        <NavigationTree rows={editorial ? [{
          ...article, activeDescendant: current === 'categories',
          expandLabel: t('navigation.expandGroup', { label: article.label }), collapseLabel: t('navigation.collapseGroup', { label: article.label }),
          children: [{ id: 'categories', label: t('developer.uiPlayground.interactions.navigationCategories'), icon: SquaresPlus,
            current: current === 'categories', onNavigate: () => setCurrent('categories'), children: [] }],
        }] : [{
          id: 'media', label: t('navigation.media'), collapsible: false, icon: Images,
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
  const [name, setName] = useState('')
  const [accordionName, setAccordionName] = useState('')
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
      <ProgressTabs value={step} onValueChange={setStep}>
        <ProgressTabs.List className="w-full overflow-x-auto [&>*]:flex-1 [&>*]:shrink-0">
          {steps.map((value, index) => <ProgressTabs.Trigger key={value} value={value} disabled={index > completedStep + 1} status={index <= completedStep ? 'completed' : value === step ? 'in-progress' : 'not-started'}>
            {t(`developer.uiPlayground.interactions.steps.${value}`)}
          </ProgressTabs.Trigger>)}
        </ProgressTabs.List>
        <div className="border-b border-ui-border-base p-4">
          <ProgressTabs.Content value="details" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.detailsTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.detailsDescription')}</Text>
            <label className="grid max-w-md gap-1.5 txt-small"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={name} onChange={event => setName(event.target.value)} placeholder={t('developer.uiPlayground.interactions.homepageQuery')} /></label>
          </ProgressTabs.Content>
          <ProgressTabs.Content value="content" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.contentTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.contentDescription')}</Text>
            <Code className="w-fit max-w-full whitespace-normal">{`{ collection: 'articles', select: { title: true } }`}</Code>
          </ProgressTabs.Content>
          <ProgressTabs.Content value="review" className="grid gap-3">
            <Heading level="h3">{t('developer.uiPlayground.interactions.reviewTitle')}</Heading>
            <Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.reviewDescription')}</Text><Text size="small">{name}</Text>
          </ProgressTabs.Content>
        </div>
        <div className="flex justify-end gap-2 pt-3">
          <Button type="button" variant="secondary" disabled={step === 'details'} onClick={() => setStep(steps[Math.max(steps.indexOf(step as typeof steps[number]) - 1, 0)]!)}>{t('developer.uiPlayground.interactions.back')}</Button>
          {step === 'review'
            ? <Button type="button" onClick={() => { setCompletedStep(2); toast.success(t('developer.uiPlayground.interactions.workflowComplete')) }}>{t('developer.uiPlayground.interactions.finish')}</Button>
            : <Button type="button" disabled={step === 'details' && !name.trim()} onClick={nextStep}>{t('developer.uiPlayground.interactions.continue')}</Button>}
        </div>
      </ProgressTabs>
    </Container>

    <Container className="grid min-w-0 gap-4 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{t('developer.uiPlayground.interactions.progressAccordion')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.progressAccordionDescription')}</Text></div>
      <ProgressAccordion type="single" collapsible value={expandedStep} onValueChange={setExpandedStep}>
        {steps.map((value, index) => <ProgressAccordion.Item key={value} value={value}>
          <ProgressAccordion.Header status={index <= completedSection ? 'completed' : value === expandedStep ? 'in-progress' : 'not-started'}>{t(`developer.uiPlayground.interactions.steps.${value}`)}</ProgressAccordion.Header>
          <ProgressAccordion.Content className="grid gap-3 pb-4">
            <Text size="small" className="text-ui-fg-subtle">{t(`developer.uiPlayground.interactions.accordion.${value}`)}</Text>
            {value === 'details' && <Input aria-label={t('developer.uiPlayground.interactions.queryName')} value={accordionName} onChange={event => setAccordionName(event.target.value)} placeholder={t('developer.uiPlayground.interactions.homepageQuery')} />}
            {value === 'content' && <Code className="w-fit max-w-full whitespace-normal">{`{ operation: 'find', collection: 'articles' }`}</Code>}
            <Button type="button" className="justify-self-start" variant="secondary" disabled={(value === 'details' && !accordionName.trim()) || index > completedSection + 1}
              onClick={() => {
                setCompletedSection(previous => Math.max(previous, index))
                setExpandedStep(steps[index + 1] ?? '')
                if (value === 'review') toast.success(t('developer.uiPlayground.interactions.workflowComplete'))
              }}>{t(value === 'review' ? 'developer.uiPlayground.interactions.finish' : 'developer.uiPlayground.interactions.continue')}</Button>
          </ProgressAccordion.Content>
        </ProgressAccordion.Item>)}
      </ProgressAccordion>
    </Container>
  </div>
}

const sampleCommand = 'bun run dev'
const sampleQuery = "{ collection: 'articles', select: { title: true } }"

export function PlaygroundOverlays() {
  const { t } = useTranslation('dashboard')
  const dashboardToast = useDashboardToast()
  const [name, setName] = useState<string>()
  const [input, setInput] = useState('')
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [promptOpen, setPromptOpen] = useState(false)
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [copies, setCopies] = useState(1)
  const menuOpener = useRef<HTMLButtonElement>(null)
  const promptOpener = useRef<HTMLButtonElement | null>(null)
  const openPromptFromMenu = useRef(false)
  const queryName = name ?? t('developer.uiPlayground.interactions.homepageQuery')
  const startEditing = (open: boolean, setOpen: (open: boolean) => void) => {
    if (open) setInput(queryName)
    setOpen(open)
  }
  const save = (setOpen: (open: boolean) => void) => {
    if (!input.trim()) return
    setName(input.trim())
    setOpen(false)
    toast.success(t('developer.uiPlayground.interactions.optionsApplied'))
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
          <DropdownMenu.Trigger asChild><Button ref={menuOpener} variant="secondary">{t('developer.uiPlayground.interactions.actions')}</Button></DropdownMenu.Trigger>
          <DropdownMenu.Content align="start" className="p-1.5 overflow-y-auto [&_[role^=menuitem]]:min-h-9 [&>[role=group]+[role=group]]:mt-2 [&_[role=separator]]:-mx-1.5 [&_[role=separator]]:my-1.5" onCloseAutoFocus={event => {
            if (!openPromptFromMenu.current) return
            event.preventDefault()
            openPromptFromMenu.current = false
            promptOpener.current = menuOpener.current
            menuOpener.current?.focus({ preventScroll: true })
            setPromptOpen(true)
          }}>
            <DropdownMenu.Label className="px-2 pt-2 pb-1.5">{t('developer.uiPlayground.interactions.queryActions')}</DropdownMenu.Label>
            <DropdownMenu.Item onSelect={() => {
              void navigator.clipboard.writeText(sampleQuery)
                .then(() => dashboardToast.success(message('developer.uiPlayground.interactions.queryCopied')))
                .catch(() => dashboardToast.error(message('developer.uiPlayground.interactions.copyFailed')))
            }}>{t('developer.uiPlayground.interactions.copyQuery')}</DropdownMenu.Item>
            <DropdownMenu.Item onSelect={() => setCopies(previous => previous + 1)}>{t('developer.uiPlayground.interactions.duplicateQuery')}</DropdownMenu.Item>
            {copies > 0 && <>
              <DropdownMenu.Separator />
              <DropdownMenu.Item className="text-ui-fg-error" onSelect={() => { openPromptFromMenu.current = true }}>{t('developer.uiPlayground.interactions.deleteQuery')}</DropdownMenu.Item>
            </>}
          </DropdownMenu.Content>
        </DropdownMenu>
        <Popover open={popoverOpen} onOpenChange={open => startEditing(open, setPopoverOpen)}>
          <Popover.Trigger asChild><Button variant="secondary">{t('developer.uiPlayground.interactions.openPopover')}</Button></Popover.Trigger>
          <Popover.Content align="start" className="grid w-72 max-w-[calc(100vw-2rem)] gap-3">
            <div className="grid gap-1"><Heading level="h3">{t('developer.uiPlayground.interactions.queryOptions')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.popoverDescription')}</Text></div>
            <label className="grid gap-1.5 txt-small"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={input} onChange={event => setInput(event.target.value)} /></label>
            <Button size="small" disabled={!input.trim()} onClick={() => save(setPopoverOpen)}>{t('developer.uiPlayground.interactions.apply')}</Button>
          </Popover.Content>
        </Popover>
        <Drawer open={drawerOpen} onOpenChange={open => startEditing(open, setDrawerOpen)}>
          <Drawer.Trigger asChild><Button variant="secondary">{t('developer.uiPlayground.interactions.openDrawer')}</Button></Drawer.Trigger>
          <Drawer.Content>
            <Drawer.Header><div className="grid gap-1"><Drawer.Title>{t('developer.uiPlayground.interactions.drawerTitle')}</Drawer.Title><Drawer.Description>{t('developer.uiPlayground.interactions.drawerDescription')}</Drawer.Description></div></Drawer.Header>
            <Drawer.Body className="grid content-start gap-4"><Text size="small">{t('developer.uiPlayground.interactions.drawerBody')}</Text><label className="grid gap-1.5 txt-small"><span>{t('developer.uiPlayground.interactions.queryName')}</span><Input value={input} onChange={event => setInput(event.target.value)} /></label></Drawer.Body>
            <Drawer.Footer><Drawer.Close asChild><Button variant="secondary">{t('developer.uiPlayground.interactions.close')}</Button></Drawer.Close><Button disabled={!input.trim()} onClick={() => save(setDrawerOpen)}>{t('developer.uiPlayground.interactions.saveChanges')}</Button></Drawer.Footer>
          </Drawer.Content>
        </Drawer>
        <Button variant="secondary" onClick={() => toast.success(t('developer.uiPlayground.interactions.toastSuccess'))}>{t('developer.uiPlayground.interactions.showToast')}</Button>
      </div>
    </Container>
    <Container className="grid gap-4 p-4 sm:p-6">
      <div className="grid gap-1"><Heading level="h2">{t('developer.uiPlayground.interactions.command')}</Heading><Text size="small" className="text-ui-fg-subtle">{t('developer.uiPlayground.interactions.commandDescription')}</Text></div>
      <Command className="flex max-w-xl items-center justify-between gap-3">
        <code className="wrap-anywhere">{sampleCommand}</code>
        <Command.Copy content={sampleCommand} aria-label={t('developer.uiPlayground.interactions.copyCommand')} />
      </Command>
    </Container>
    <Prompt open={promptOpen} onOpenChange={setPromptOpen} variant="danger">
      <Prompt.Content onCloseAutoFocus={event => {
        if (!promptOpener.current?.isConnected) return
        event.preventDefault()
        promptOpener.current.focus({ preventScroll: true })
      }}>
        <Prompt.Header><Prompt.Title>{t('developer.uiPlayground.interactions.deletePromptTitle')}</Prompt.Title><Prompt.Description>{t('developer.uiPlayground.interactions.deletePromptDescription')}</Prompt.Description></Prompt.Header>
        <Prompt.Footer><Prompt.Cancel>{t('developer.uiPlayground.interactions.cancel')}</Prompt.Cancel><Prompt.Action onClick={() => setCopies(previous => Math.max(0, previous - 1))}>{t('developer.uiPlayground.interactions.deleteQuery')}</Prompt.Action></Prompt.Footer>
      </Prompt.Content>
    </Prompt>
  </>
}
