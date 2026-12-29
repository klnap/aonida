import { dashboardActions } from 'aonida/contracts/dashboard'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Button, Drawer, Input, Select, Text } from 'aonida/ui'
import { DashboardRequestError } from 'aonida/contracts/dashboard'
import type { DashboardClient } from 'aonida/dashboard/api/client.js'
import type { DashboardField, DashboardJobExecution, DashboardModel } from 'aonida/contracts/dashboard'
import type { ImportResult, ImportFieldMapping, ImportExportInspection, ImportValidationResult } from '@aonida/modules/browser'
import { dashboardErrorMessage } from 'aonida/dashboard/i18n/errors.js'
import { useBootstrap } from 'aonida/dashboard/api/dashboard-queries.js'

type Mode = 'import' | 'export'
type ImportStep = 'upload' | 'mapping' | 'validation' | 'confirm' | 'results'

export function ContentTransferDrawer(props: { readonly client: DashboardClient; readonly model: DashboardModel; readonly locale?: string; readonly allLocales: boolean; readonly locales: readonly string[]; readonly stage: 'draft' | 'published'; readonly ids: readonly string[]; readonly where?: Record<string, unknown> | undefined; readonly publication?: 'draft' | 'published' | 'modified' | undefined; readonly translation?: import('@aonida/modules/browser').TranslationFilter | undefined; readonly onImported: () => void; readonly open: boolean; readonly mode: Mode; readonly onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation('dashboard')
  const bootstrap = useBootstrap().data
  const background = bootstrap?.backgroundContentTransfer === true
  const queryClient = useQueryClient()
  const storageKey = bootstrap?.workspaceIdentity ? JSON.stringify(['aonida.transfer', bootstrap.workspaceIdentity, props.model.id, props.mode]) : undefined
  const [submitted, setSubmitted] = useState<{ storageKey?: string | undefined; mode: Mode; id?: string | undefined }>()
  const remembered = useMemo(() => readTransferJob(storageKey), [storageKey, props.open])
  const jobId = submitted?.storageKey === storageKey && submitted?.mode === props.mode ? submitted.id : remembered
  const jobKey = ['dashboard', 'transfer-job', bootstrap?.workspaceIdentity, jobId] as const
  const job = useQuery({
    queryKey: jobKey,
    enabled: Boolean(props.open && background && jobId),
    queryFn: ({ signal }) => props.client.contentTransferJob(jobId!, signal),
    refetchInterval: query => query.state.status !== 'error' && pendingJob(query.state.data) ? 1_000 : false,
  })
  const [file, setFile] = useState<File>()
  const [inspection, setInspection] = useState<ImportExportInspection>()
  const [worksheet, setWorksheet] = useState('')
  const [mapping, setMapping] = useState<ImportFieldMapping[]>([])
  const actions = dashboardActions(props.model)
  const [importMode, setImportMode] = useState<'create' | 'update' | 'upsert'>(actions.create ? 'create' : 'update')
  const [matchField, setMatchField] = useState('')
  const [idColumn, setIdColumn] = useState('')
  const [localeColumn, setLocaleColumn] = useState('')
  const [emptyCell, setEmptyCell] = useState<'omit' | 'empty-string' | 'null'>('omit')
  const [step, setStep] = useState<ImportStep>('upload')
  const [validation, setValidation] = useState<ImportValidationResult>()
  const [result, setResult] = useState<ImportResult>()
  const [format, setFormat] = useState<'json' | 'csv' | 'xlsx'>('json')
  const [scope, setScope] = useState<'all' | 'filtered' | 'selected'>('all')
  const [fields, setFields] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [issueQuery, setIssueQuery] = useState('')
  const [issuePage, setIssuePage] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const requestGeneration = useRef(0)
  const requestKind = useRef<'inspect' | 'validate' | 'import' | undefined>(undefined)
  const lastRefreshedJob = useRef<string | undefined>(undefined)
  const transferLocale = props.allLocales ? undefined : props.locale
  const eligible = useMemo(() => flattenFields(props.model.fields).filter(field => field.type !== 'computed' && field.type !== 'generated' && !field.readOnly), [props.model.fields])
  const eligibleRef = useRef(eligible)
  eligibleRef.current = eligible
  const config = useMemo(() => ({ mode: importMode, ...(worksheet ? { worksheet } : {}), mapping, ...(matchField ? { matchField } : {}), ...(idColumn ? { idColumn } : {}), ...(localeColumn ? { localeColumn } : {}), emptyCell }), [importMode, worksheet, mapping, matchField, idColumn, localeColumn, emptyCell])

  const remember = (id?: string) => {
    setSubmitted({ storageKey, mode: props.mode, id })
    if (!storageKey) return
    try { if (id) localStorage.setItem(storageKey, id); else localStorage.removeItem(storageKey) } catch { /* Private browsing may disable storage. */ }
  }
  useEffect(() => {
    if (props.mode !== 'import' || !job.data || pendingJob(job.data) || lastRefreshedJob.current === job.data.id) return
    lastRefreshedJob.current = job.data.id
    props.onImported()
  }, [job.data, props.mode, props.onImported])

  const clearFileState = () => { requestGeneration.current++; requestKind.current = undefined; controller.current?.abort(); setInspection(undefined); setWorksheet(''); setMapping([]); setIdColumn(''); setLocaleColumn(''); setEmptyCell('omit'); setValidation(undefined); setResult(undefined); setStep('upload'); setError(undefined) }
  useEffect(() => { if (!props.open) { controller.current?.abort(); return }; if (props.mode === 'export') setFields(eligibleRef.current.map(field => field.path)); return () => controller.current?.abort() }, [props.open, props.mode])
  useEffect(() => {
    if (requestKind.current === 'inspect') return
    requestGeneration.current++; controller.current?.abort(); setValidation(undefined); setResult(undefined)
    if (step === 'validation' || step === 'confirm') setStep('mapping')
  }, [config])
  const visibleIssues = useMemo(() => {
    const matches = (validation?.issues ?? []).filter(issue => `${issue.item} ${issue.path ?? ''} ${issue.code} ${issue.message}`.toLocaleLowerCase().includes(issueQuery.trim().toLocaleLowerCase()))
    return { total: matches.length, items: matches.slice(issuePage * 50, issuePage * 50 + 50) }
  }, [validation?.issues, issueQuery, issuePage])

  const inspectFile = async (next: File) => {
    setFile(next); clearFileState(); setBusy(true)
    const request = new AbortController(); controller.current = request; const generation = ++requestGeneration.current
    requestKind.current = 'inspect'
    try {
      const inspected = await props.client.inspectContentTransfer(props.model.id, next, transferLocale, request.signal)
      if (request.signal.aborted || generation !== requestGeneration.current) return
      setInspection(inspected); setWorksheet(inspected.worksheets?.[0] ?? '')
      const targets = new Set<string>()
      setMapping((inspected.headers ?? []).map(column => {
        if (column.toLocaleLowerCase() === 'locale') return { column, field: null }
        const exact = eligible.find(field => field.path === column || field.name === column)
        const field = exact && !targets.has(exact.path) ? exact.path : null
        if (field) targets.add(field)
        return { column, field }
      }))
      setIdColumn(inspected.headers?.includes('id') ? 'id' : '')
      setLocaleColumn(inspected.headers?.find(header => header.toLocaleLowerCase() === 'locale') ?? '')
      setStep('mapping')
    } catch (cause) { if (!request.signal.aborted) setError(dashboardErrorMessage(t, cause)) }
    finally { if (controller.current === request) setBusy(false) }
  }

  const validate = async (items?: readonly number[]) => {
    if (!file) return
    setBusy(true); setError(undefined); const request = new AbortController(); controller.current = request
    requestKind.current = 'validate'
    const generation = ++requestGeneration.current
    try {
      const validated = await props.client.validateContentTransfer(props.model.id, file, config, transferLocale, request.signal, items)
      if (request.signal.aborted || generation !== requestGeneration.current) return
      if (items) { remember(); setResult(undefined) }
      setValidation(validated)
      setStep('validation')
    }
    catch (cause) { if (!request.signal.aborted) setError(dashboardErrorMessage(t, cause)) }
    finally { if (controller.current === request) setBusy(false) }
  }

  const execute = async () => {
    if (!file || !validation?.reviewId || validation.invalid > 0) return
    setBusy(true); setError(undefined); const request = new AbortController(); controller.current = request
    requestKind.current = 'import'
    const generation = ++requestGeneration.current
    try {
      if (background) {
        const queued = await props.client.queueContentImport(props.model.id, file, config, transferLocale, request.signal, validation.reviewId)
        if (!request.signal.aborted && generation === requestGeneration.current) remember(queued.id)
        return
      }
      const imported = await props.client.importContentTransfer(props.model.id, file, config, transferLocale, request.signal, validation.reviewId)
      if (!request.signal.aborted && generation === requestGeneration.current) { setResult(imported); setStep('results'); props.onImported() }
    }
    catch (cause) {
      if (request.signal.aborted) return
      if (background && cause instanceof DashboardRequestError && cause.status === 0) {
        setValidation(undefined)
        setStep('mapping')
        setError(t('collections.transfer.interrupted'))
      } else {
        setValidation(undefined)
        setStep('mapping')
        setError(dashboardErrorMessage(t, cause))
      }
    }
    finally { if (controller.current === request) setBusy(false) }
  }

  const exportNow = async () => {
    setBusy(true); setError(undefined); const request = new AbortController(); controller.current = request; const generation = ++requestGeneration.current
    try {
      const input = { format, scope, ...(scope === 'selected' ? { ids: props.ids } : {}), ...(scope === 'filtered' && props.where ? { where: props.where } : {}), ...(scope === 'filtered' && props.publication ? { publication: props.publication } : {}), ...(scope === 'filtered' && props.translation ? { translation: props.translation } : {}), fields, stage: props.stage, ...(!props.allLocales && props.locale ? { locale: props.locale } : {}), ...(props.allLocales && props.locales.length ? { locales: props.locales } : {}) }
      if (background) {
        const queued = await props.client.queueContentExport(props.model.id, input, request.signal)
        if (!request.signal.aborted && generation === requestGeneration.current) remember(queued.id)
        return
      }
      const exported = await props.client.exportContentTransfer(props.model.id, input, transferLocale, request.signal)
      if (request.signal.aborted || generation !== requestGeneration.current) return
      saveTransferFile(exported)
    } catch (cause) { if (!request.signal.aborted && generation === requestGeneration.current) setError(dashboardErrorMessage(t, cause)) }
    finally { if (controller.current === request) setBusy(false) }
  }

  const jobAction = async (action: 'cancel' | 'download') => {
    if (!jobId) return
    setBusy(true)
    setError(undefined)
    const request = new AbortController()
    controller.current = request
    try {
      if (action === 'cancel') queryClient.setQueryData(jobKey, await props.client.cancelContentTransferJob(jobId))
      else {
        const file = await props.client.downloadContentTransferJob(jobId, request.signal)
        if (!request.signal.aborted) saveTransferFile(file)
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(dashboardErrorMessage(t, cause))
    } finally { if (controller.current === request) setBusy(false) }
  }
  const showJob = Boolean(background && jobId)
  const jobResult = props.mode === 'import' ? importJobResult(job.data?.result) : undefined
  const conflicts = jobResult?.conflicts ?? result?.items.filter(item =>
    item.issues.some(issue => issue.code === 'IMPORT_REVIEW_CONFLICT')).map(item => item.index)
  const reviewConflicts = file && conflicts?.length && !(jobResult?.unknown || result?.unknown)
    ? <Button type="button" size="sm" disabled={busy} onClick={() => void validate(conflicts)}>
        {t('collections.transfer.validate')} ({conflicts.length})
      </Button> : null
  const close = (open: boolean) => { if (!open && busy) return; props.onOpenChange(open); if (!open) clearFileState() }
  return <Drawer open={props.open} onOpenChange={close}>
    <Drawer.Content><Drawer.Header><Drawer.Title>{t(props.mode === 'import' ? 'collections.transfer.importTitle' : 'collections.transfer.exportTitle')}</Drawer.Title></Drawer.Header>
      <Drawer.Body className="grid content-start gap-4" aria-busy={busy}>
        {showJob ? <section className="grid gap-3" role="status">
          {job.isError ? <><Text size="small">{dashboardErrorMessage(t, job.error)}</Text><Button type="button" size="sm" variant="secondary" onClick={() => void job.refetch()}>{t('common.actions.retry')}</Button></>
            : !job.data ? <Text size="small">{t('common.status.loading')}</Text> : <>
              <Text className="font-medium">{t(`settings.jobs.statuses.${job.data.status}`)}</Text>
              {pendingJob(job.data) && <progress className="w-full" max={100} value={job.data.progress?.percent} aria-label={t('settings.jobs.progress')} />}
              {jobResult && <Text size="small">{t('collections.transfer.resultCounts', { ...jobResult, skipped: jobResult.total - jobResult.processed })}</Text>}
              {jobResult && reviewConflicts}
              {jobResult && jobResult.unknown > 0 && <Text size="small" role="alert">{t('collections.transfer.unknownOutcome')}</Text>}
              {props.mode === 'import' && !jobResult && job.data.attempts > 0 && (job.data.status === 'cancelled' || job.data.status === 'failed') &&
                <Text size="small" role="alert">{t('collections.transfer.interrupted')}</Text>}
              {job.data.error && <Text size="small">{job.data.error.message}</Text>}
            </>}
        </section> : props.mode === 'import' ? <>
          <Text size="small" className="text-ui-fg-subtle">{t('collections.transfer.importIntro', { model: props.model.label })}</Text>
          <label className="grid gap-2 rounded-md border border-dashed p-4 text-sm" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); const dropped = event.dataTransfer.files[0]; if (dropped && !busy) void inspectFile(dropped) }}>{t('collections.transfer.chooseFile')}<Input type="file" accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy} onChange={event => { const selected = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (selected) void inspectFile(selected) }} /></label>
          {file && <div className="flex items-center justify-between gap-2 text-sm"><span className="truncate">{file.name} · {(file.size / 1024).toFixed(1)} {t('collections.transfer.kib')}</span><Button type="button" size="sm" variant="ghost" onClick={() => { setFile(undefined); clearFileState() }}>{t('collections.transfer.remove')}</Button></div>}
          {inspection && <fieldset disabled={busy} className="grid content-start gap-4 border-0 p-0">
            <Text size="small" role="status">{t('collections.transfer.inputItems', { format: inspection.format.toUpperCase(), count: inspection.items })}</Text>
            {inspection.worksheets && <label className="grid gap-1 text-sm">{t('collections.transfer.worksheet')}<Select value={worksheet} onValueChange={setWorksheet}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content>{inspection.worksheets.map(name => <Select.Item key={name} value={name}>{name}</Select.Item>)}</Select.Content></Select></label>}
            <label className="grid gap-1 text-sm">{t('collections.transfer.importMode')}<Select value={importMode} onValueChange={value => setImportMode(value as typeof importMode)}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content>{actions.create && <Select.Item value="create">{t('collections.transfer.createOnly')}</Select.Item>}{actions.update && <Select.Item value="update">{t('collections.transfer.updateExisting')}</Select.Item>}{actions.create && actions.update && <Select.Item value="upsert">{t('collections.transfer.upsert')}</Select.Item>}</Select.Content></Select></label>
            {inspection.headers && <label className="grid gap-1 text-sm">{t('collections.transfer.identityColumn')}<Select value={idColumn || '__none'} onValueChange={value => { const selected = value === '__none' ? '' : value; setIdColumn(selected); if (selected) setMapping(current => current.map(item => item.column === selected ? { ...item, field: null } : item)) }}><Select.Trigger><Select.Value placeholder={t('collections.transfer.noIdColumn')} /></Select.Trigger><Select.Content><Select.Item value="__none">{t('collections.transfer.noIdColumn')}</Select.Item>{inspection.headers.map(header => <Select.Item key={header} value={header}>{header}</Select.Item>)}</Select.Content></Select></label>}
            {inspection.headers && props.model.localization !== 'none' && <label className="grid gap-1 text-sm">{props.allLocales ? t('collections.transfer.localeColumnRequired') : t('collections.transfer.localeColumn')}<Select value={localeColumn || '__none'} onValueChange={value => { const selected = value === '__none' ? '' : value; setLocaleColumn(selected); if (selected) setMapping(current => current.map(item => item.column === selected ? { ...item, field: null } : item)) }}><Select.Trigger><Select.Value placeholder={t('collections.transfer.selectedLocale')} /></Select.Trigger><Select.Content>{!props.allLocales && <Select.Item value="__none">{t('collections.transfer.selectedLocale')}</Select.Item>}{inspection.headers.map(header => <Select.Item key={header} value={header}>{header}</Select.Item>)}</Select.Content></Select></label>}
            {(importMode === 'upsert' || importMode === 'update') && <label className="grid gap-1 text-sm">{t('collections.transfer.matchField')}<Select value={matchField || '__none'} onValueChange={value => setMatchField(value === '__none' ? '' : value)}><Select.Trigger><Select.Value placeholder={t('collections.transfer.noMatchField')} /></Select.Trigger><Select.Content><Select.Item value="__none">{t('collections.transfer.noMatchField')}</Select.Item>{eligible.filter(field => field.unique).map(field => <Select.Item key={field.path} value={field.path}>{field.label ?? field.path}</Select.Item>)}</Select.Content></Select></label>}
            {inspection.headers && inspection.format !== 'json' && <label className="grid gap-1 text-sm">{t('collections.transfer.emptyCells')}<Select value={emptyCell} onValueChange={value => setEmptyCell(value as typeof emptyCell)}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="omit">{t('collections.transfer.keepExisting')}</Select.Item><Select.Item value="empty-string">{t('collections.transfer.clearToEmpty')}</Select.Item><Select.Item value="null">{t('collections.transfer.clearToNull')}</Select.Item></Select.Content></Select></label>}
            {inspection.headers && <div className="max-h-72 overflow-auto rounded-md border"><table className="w-full text-sm"><thead><tr><th className="p-2 text-start">{t('collections.transfer.inputColumn')}</th><th className="p-2 text-start">{t('collections.transfer.contentField')}</th></tr></thead><tbody>{mapping.map((item, index) => <tr key={item.column} className="border-t"><td className="max-w-52 truncate p-2">{item.column}</td><td className="p-2"><Select disabled={item.column === localeColumn || item.column === idColumn} value={item.field ?? '__ignore'} onValueChange={value => setMapping(current => current.map((entry, row) => row === index ? { ...entry, field: value === '__ignore' ? null : value } : entry))}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="__ignore">{t('collections.transfer.ignoreColumn')}</Select.Item>{eligible.map(field => <Select.Item key={field.path} value={field.path}>{field.label ?? field.path}{field.required ? ` · ${t('collections.transfer.rowRequired')}` : ''}</Select.Item>)}</Select.Content></Select></td></tr>)}</tbody></table></div>}
          </fieldset>}
          {validation && <section className="grid gap-2"><Text size="small">{t('collections.transfer.review', { model: props.model.label, mode: importMode, locale: props.locale ?? t('collections.transfer.allFileLocales'), matching: matchField || idColumn || t('collections.transfer.noExplicitMatch') })}</Text><Text size="small">{t('collections.transfer.validationCounts', { total: validation.total, valid: validation.valid, invalid: validation.invalid, warnings: validation.warnings })}</Text><Text size="small">{t('collections.transfer.expected', { creates: validation.creates, updates: validation.updates })}</Text>
            <Input aria-label={t('collections.transfer.searchIssues')} placeholder={t('collections.transfer.searchIssues')} value={issueQuery} onChange={event => { setIssueQuery(event.currentTarget.value); setIssuePage(0) }} />
            <ul className="max-h-60 overflow-auto divide-y rounded-md border text-sm">{visibleIssues.items.map((issue, index) => <li key={`${issue.item}:${issue.path}:${index}`} className="p-2"><strong>{t('collections.transfer.rowIssue', { row: issue.item, path: issue.path ? ` · ${issue.path}` : '' })}</strong>: {issue.message}</li>)}</ul>
            {visibleIssues.total > 50 && <div className="flex items-center justify-between"><Text size="xsmall">{t('collections.transfer.showing', { from: issuePage * 50 + 1, to: Math.min((issuePage + 1) * 50, visibleIssues.total), count: visibleIssues.total })}</Text><div className="flex gap-2"><Button type="button" size="sm" variant="ghost" disabled={!issuePage} onClick={() => setIssuePage(page => page - 1)}>{t('collections.transfer.previous')}</Button><Button type="button" size="sm" variant="ghost" disabled={(issuePage + 1) * 50 >= visibleIssues.total} onClick={() => setIssuePage(page => page + 1)}>{t('collections.transfer.next')}</Button></div></div>}</section>}
          {step === 'confirm' && validation && <section className="grid gap-2 rounded-md border p-3"><strong>{t('collections.transfer.confirmTitle')}</strong><Text size="small">{t('collections.transfer.confirmDetails', { model: props.model.label, mode: importMode, locales: localeColumn ? t('collections.transfer.localeColumnSource', { column: localeColumn }) : transferLocale || t('collections.transfer.allFileLocales'), matching: matchField || idColumn || t('collections.transfer.noExplicitMatch'), creates: validation.creates, updates: validation.updates })}</Text><Text size="small">{t('collections.transfer.partialFailureNote')}</Text></section>}
          {result && <section role="status" className="grid gap-2 rounded-md border p-3"><strong>{result.failed || result.unknown ? t('collections.transfer.partial') : result.cancelled ? t('collections.transfer.cancelled') : t('collections.transfer.completed')}</strong><Text size="small">{t('collections.transfer.resultCounts', { created: result.created, updated: result.updated, failed: result.failed, unknown: result.unknown, skipped: result.total - result.processed })}</Text>{result.unknown > 0 && <Text role="alert" size="small" className="text-ui-fg-error">{t('collections.transfer.unknownOutcome')}</Text>}<ul className="max-h-48 overflow-auto divide-y text-sm">{result.items.filter(item => item.outcome === 'failed' || item.outcome === 'unknown').slice(0, 100).map(item => <li key={item.index} className="py-2">{t('collections.transfer.failedRow', { row: item.sourceRows?.join(', ') ?? item.index, message: item.issues.map(issue => issue.message).join('; ') })}</li>)}</ul>{reviewConflicts}{result.failed + result.unknown > 100 && <Text size="xsmall">{t('collections.transfer.showingFailures')}</Text>}</section>}
        </> : <>
          <Text size="small" className="text-ui-fg-subtle">{t('collections.transfer.exportIntro')}</Text>
          <fieldset disabled={busy} className="grid content-start gap-4 border-0 p-0">
          <label className="grid gap-1 text-sm">{t('collections.transfer.format')}<Select value={format} onValueChange={value => setFormat(value as typeof format)}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="json">{t('collections.transfer.json')}</Select.Item><Select.Item value="csv">{t('collections.transfer.csv')}</Select.Item><Select.Item value="xlsx">{t('collections.transfer.xlsx')}</Select.Item></Select.Content></Select></label>
          <label className="grid gap-1 text-sm">{t('collections.transfer.scope')}<Select value={scope} onValueChange={value => setScope(value as typeof scope)}><Select.Trigger><Select.Value /></Select.Trigger><Select.Content><Select.Item value="all">{t('collections.transfer.all')}</Select.Item><Select.Item value="filtered">{t('collections.transfer.filtered')}</Select.Item><Select.Item value="selected" disabled={!props.ids.length}>{t('collections.transfer.selected', { count: props.ids.length })}</Select.Item></Select.Content></Select></label>
          <fieldset className="grid max-h-64 gap-2 overflow-auto rounded-md border p-3"><legend className="px-1 text-sm">{t('collections.transfer.fields')}</legend>{eligible.map(field => <label key={field.path} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={fields.includes(field.path)} onChange={event => setFields(current => event.target.checked ? [...current, field.path] : current.filter(path => path !== field.path))} />{field.label ?? field.path}{field.localized ? ` · ${t('collections.transfer.localized')}` : ''}</label>)}</fieldset>
          </fieldset>
        </>}
        {error && <Text role="alert" size="small" className="text-ui-fg-error">{error}</Text>}
      </Drawer.Body>
      <Drawer.Footer>{showJob ? <>
        <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => close(false)}>{t('collections.transfer.close')}</Button>
        {pendingJob(job.data) ? <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void jobAction('cancel')}>{t('settings.jobs.cancel')}</Button>
          : (job.data || job.isError) && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { remember(); clearFileState() }}>{t('collections.transfer.newTransfer')}</Button>}
        {props.mode === 'export' && job.data?.status === 'succeeded' && <Button type="button" size="sm" loading={busy} disabled={busy} onClick={() => void jobAction('download')}>{t('collections.transfer.download')}</Button>}
      </> : props.mode === 'import' ? step === 'upload' ? <Button type="button" size="sm" variant="secondary" onClick={() => close(false)}>{t('collections.transfer.close')}</Button>
        : step === 'mapping' ? <><Button type="button" size="sm" variant="secondary" onClick={() => setStep('upload')}>{t('collections.transfer.back')}</Button><Button type="button" size="sm" loading={busy} disabled={busy || !file} onClick={() => void validate()}>{t('collections.transfer.validate')}</Button></>
        : step === 'validation' ? <><Button type="button" size="sm" variant="secondary" onClick={() => setStep('mapping')} disabled={busy}>{t('collections.transfer.editMapping')}</Button><Button type="button" size="sm" disabled={busy || !validation?.reviewId || validation.invalid > 0} onClick={() => setStep('confirm')}>{t('collections.transfer.confirmAction')}</Button></>
        : step === 'confirm' ? <><Button type="button" size="sm" variant="secondary" onClick={() => setStep('validation')} disabled={busy}>{t('collections.transfer.backToValidation')}</Button><Button type="button" size="sm" loading={busy} disabled={busy || !validation?.reviewId || validation.invalid > 0} onClick={() => void execute()}>{t('collections.transfer.importAction', { creates: validation?.creates ?? 0, updates: validation?.updates ?? 0 })}</Button></>
        : <Button type="button" size="sm" onClick={() => close(false)}>{t('collections.transfer.done')}</Button>
        : <><Button type="button" size="sm" variant="secondary" onClick={() => close(false)}>{t('collections.transfer.close')}</Button><Button type="button" size="sm" loading={busy} disabled={busy || !fields.length || scope === 'selected' && !props.ids.length} onClick={() => void exportNow()}>{t('collections.transfer.exportAction')}</Button></>}</Drawer.Footer>
    </Drawer.Content>
  </Drawer>
}

function pendingJob(job: DashboardJobExecution | undefined): boolean {
  return job?.status === 'queued' || job?.status === 'running'
}

function readTransferJob(key: string | undefined): string | undefined {
  if (!key) return
  try { return localStorage.getItem(key) ?? undefined } catch { return undefined }
}

function importJobResult(value: DashboardJobExecution['result']) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { total, processed, created, updated, failed, unknown, conflicts } = value as Readonly<Record<string, unknown>>
  if (typeof total !== 'number' || typeof processed !== 'number' || typeof created !== 'number' ||
      typeof updated !== 'number' || typeof failed !== 'number' || typeof unknown !== 'number') return
  return { total, processed, created, updated, failed, unknown,
    conflicts: Array.isArray(conflicts) && conflicts.every(Number.isSafeInteger) ? conflicts as number[] : [] }
}

function saveTransferFile(file: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(file.blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = file.filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
}

function flattenFields(fields: readonly DashboardField[], prefix = ''): DashboardField[] {
  return fields.flatMap(field => {
    const path = prefix ? `${prefix}.${field.name}` : field.name
    return [{ ...field, path }, ...(field.type === 'group' && field.fields ? flattenFields(field.fields, path) : [])]
  })
}
