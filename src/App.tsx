import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDownToLine, ArrowLeftRight, ArrowUpRight, ArrowUpToLine, CalendarDays, Check, ClipboardPaste, ChevronDown, ChevronRight, Database, FlaskConical, FolderKanban, HardDrive, Keyboard, Languages, Link2, Network, Plus, QrCode, RotateCcw, Search, SunMoon } from 'lucide-react'
import { appendWorkspaceResources, changeCanvasNotes, deleteResource, duplicateProject, duplicateResource, initializeWorkspace, observeResourceChanges, readWorkspace, replaceWorkspace, restoreResourceSnapshot, reorderQueueProject, restoreBackup, saveResource, setMonthlyCap, setWorkspaceCurrency } from './storage'
import { defaultCurrency, kindLabels, localDate, makeResource, resourceKinds, type CanvasNote, type Currency, type Project, type Resource, type ResourceKind } from './model'
import { makeDemo } from './demo'
import { makePreset, presets, presetSummary } from './presets'
import { describeBackupError, EncryptedBackupError, exportWorkspace, exportWorkspaceEncrypted, readBackup, readBackupFile, type EncryptedBackup } from './files'
import { decodeSnapshot, encodeSnapshot, SnapshotTooLargeError, snapshotFromHash, snapshotUrl, type Snapshot } from './snapshot'
import { checkReminders } from './reminders'
import type { Language, Message } from './i18n'
import { PreferencesProvider, usePreferences } from './preferences'
import { nextTheme, themePreferences, type ThemePreference } from './theme'
import { Topology, type GraphMode } from './Topology'
import { advanceCanvasJournal, canvasHistoryShortcut, emptyCanvasJournal, nextCanvasChange, recordCanvasChange, type CanvasChange, type HistoryDirection } from './canvasHistory'
import type { PositionMap } from './layout'
import { DatabaseMap, Renewals, TopologyStats, WorkspaceOverview } from './Screens'
import { ExecutionQueue } from './ExecutionQueue'
import { formatHandoff, formatProjectMarkdown, type ProjectMarkdownOptions } from './handoff'
import { QuickContext } from './ProjectContext'
import { OfflineStatus } from './OfflineStatus'
import { SecretWarning } from './SecretWarning'
import { findSecrets, redactSecrets, redactResource, scanResources } from './secretScan'
import { ResourceDrawer } from './ResourceDrawer'
import { CompareSnapshots } from './CompareSnapshots'
import { SnapshotQr } from './SnapshotQr'
import { CloseButton, KindIcon, Modal } from './ui'
import { shortcutGuide, viewShortcuts, workspaceShortcut } from './shortcuts'
import type { CommandAction } from './CommandPalette'

import { BackupPreview } from './BackupPreview'
import type { Backup } from './backupDiff'
import { readInfrastructureFile } from './infrastructureImport'
import { infrastructureErrorMessage, InfrastructurePaste, InfrastructurePreview } from './InfrastructurePreview'

const CommandPalette = lazy(() => import('./CommandPalette'))

const views = {
  projects: { label: 'Execution Queue', title: 'Execution Queue', description: 'Local-first developer control plane — pick up any project where you left off, see its next step, and map every domain, database & service it depends on.', icon: FolderKanban },
  topology: { label: 'Topology Canvas', title: 'Topology Canvas', description: 'Trace what each project depends on and open its next step from the map.', icon: Network },
  databases: { label: 'Database Map', title: 'Database Map', description: 'Inventory your database instances and the projects that depend on them.', icon: Database },
  renewals: { label: 'Domains & Subscriptions', title: 'Domains & Subscriptions', description: 'Track renewal dates, recurring costs, and billing reminders.', icon: CalendarDays },
} as const
type View = keyof typeof views
const themeLabels: Record<ThemePreference, Message> = { light: 'Light', matte: 'Matte', black: 'Obsidian Black', system: 'System' }
const emptyResources: Resource[] = []
const emptyNotes: CanvasNote[] = []
const shortcutPreference = 'stackatlas:single-key-shortcuts'
type WorkspaceQuery = { workspace: Awaited<ReturnType<typeof readWorkspace>>; error: boolean }
type WorkspaceReplacement = Parameters<typeof replaceWorkspace>[0]

function getView(): View {
  const hash = window.location.hash.slice(1)
  return Object.hasOwn(views, hash) ? hash as View : 'projects'
}

function getGraphMode(): GraphMode {
  try {
    const saved = localStorage.getItem('stackatlas:graph-mode')
    if (saved === 'list' || saved === 'graph') return saved
  } catch {
    // Choose the default view when layout preferences are unavailable.
  }
  return window.matchMedia('(max-width: 560px)').matches ? 'list' : 'graph'
}

const reminderPreferenceKey = 'stackatlas:renewal-reminders'

function readReminderPreference() {
  try { return localStorage.getItem(reminderPreferenceKey) !== 'off' } catch { return true }
}

function notificationPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
}

function AddMenu({ create }: { create: (kind: ResourceKind) => void }) {
  const { t } = usePreferences()
  const menu = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])
  return (
    <details className="add-menu" ref={menu} onKeyDown={(event) => {
      if (event.key === 'Escape' && menu.current?.open) {
        menu.current.open = false
        menu.current.querySelector('summary')?.focus()
      }
    }}>
      <summary className="button primary"><Plus size={17} />{t('Add resource')}<ChevronDown size={14} /></summary>
      <div className="add-options">
        {resourceKinds.map((kind) => <button key={kind} type="button" onClick={() => { if (menu.current) menu.current.open = false; create(kind) }}><KindIcon kind={kind} />{t(kindLabels[kind].name)}</button>)}
      </div>
    </details>
  )
}

export default function App() {
  const query = useLiveQuery<WorkspaceQuery>(async () => {
    try {
      return { workspace: await readWorkspace(), error: false }
    } catch {
      return { workspace: undefined, error: true }
    }
  })
  return <PreferencesProvider currency={query?.workspace?.currency ?? defaultCurrency}><WorkspaceApp query={query} /></PreferencesProvider>
}

function WorkspaceApp({ query }: { query: WorkspaceQuery | undefined }) {
  const { t, theme, themePreference, setTheme, language, setLanguage, currency, money } = usePreferences()
  const [view, setView] = useState(getView)
  const [graphMode, setGraphMode] = useState(getGraphMode)
  const [canvasLocked, setCanvasLocked] = useState(false)
  const [positions, setPositions] = useState<PositionMap>(() => new Map())
  const positionsRef = useRef(positions)
  const dragStartRef = useRef<PositionMap | null>(null)
  const [dragging, setDragging] = useState(false)
  const [canvasJournal, setCanvasJournal] = useState(emptyCanvasJournal)
  const journalRef = useRef(canvasJournal)
  const restoringRef = useRef(false)
  const rememberChange = useCallback((change: CanvasChange) => {
    journalRef.current = recordCanvasChange(journalRef.current, change)
    setCanvasJournal(journalRef.current)
  }, [])
  useEffect(() => observeResourceChanges(rememberChange), [rememberChange])

  function clearCanvasHistory(resetPositions = false) {
    journalRef.current = emptyCanvasJournal()
    setCanvasJournal(journalRef.current)
    if (resetPositions) updatePositions(() => new Map())
  }

  function updatePositions(update: (previous: PositionMap) => PositionMap, remember = false) {
    const before = positionsRef.current
    const after = update(before)
    positionsRef.current = after
    setPositions(after)
    if (remember && dragStartRef.current === null) rememberChange({ kind: 'layout', before, after })
  }

  const beginDrag = useCallback(() => {
    if (dragStartRef.current !== null) return
    dragStartRef.current = positionsRef.current
    setDragging(true)
  }, [])

  const finishDrag = useCallback(() => {
    const before = dragStartRef.current
    if (before === null) return
    dragStartRef.current = null
    setDragging(false)
    rememberChange({ kind: 'layout', before, after: positionsRef.current })
  }, [rememberChange])
  const [now, setNow] = useState(Date.now)
  const [initializationError, setInitializationError] = useState(false)
  const [permission, setPermission] = useState(notificationPermission)
  const [remindersEnabled, setRemindersEnabled] = useState(readReminderPreference)
  const remindersEnabledRef = useRef(remindersEnabled)
  const [selection, setSelection] = useState<{ resource: Resource; existing: boolean } | null>(null)
  const [quickLog, setQuickLog] = useState<Project | null>(null)
  const [viewFocus, setViewFocus] = useState<{ view: 'topology' | 'projects'; id: string } | null>(null)
  const [confirmation, setConfirmation] = useState<{ title: Message; detail: Message; label: Message; replacement: WorkspaceReplacement; message: Message; destructive?: boolean; after?: () => void } | null>(null)
  const [backupPreview, setBackupPreview] = useState<{ current: Backup; backup: Backup } | null>(null)
  const [comparing, setComparing] = useState(false)
  const [qrLink, setQrLink] = useState<string | null>(null)
  const [snapshotPreview, setSnapshotPreview] = useState<Snapshot | null>(null)
  const [toast, setToast] = useState<{ message: Message; error?: boolean; backupError?: unknown } | null>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false)
  const [expiringRenewalsOnly, setExpiringRenewalsOnly] = useState(false)
  const [busy, setBusy] = useState(false)
  const [showShortcuts, setShowShortcuts] = useState(false)
  const [singleKeyShortcuts, setSingleKeyShortcuts] = useState(() => {
    try { return localStorage.getItem(shortcutPreference) !== 'off' } catch { return true }
  })
  const [showTemplates, setShowTemplates] = useState(false)
  const [encryptExport, setEncryptExport] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [passphraseConfirm, setPassphraseConfirm] = useState('')
  const [passphraseError, setPassphraseError] = useState<Message | null>(null)
  const [decrypting, setDecrypting] = useState<{ backup: EncryptedBackup; fileName: string } | null>(null)
  const [decryptPassphrase, setDecryptPassphrase] = useState('')
  const [decryptError, setDecryptError] = useState<Message | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const [includeDev, setIncludeDev] = useState(false)
  const [pasting, setPasting] = useState(false)
  const infrastructureInput = useRef<HTMLInputElement>(null)
  const [infrastructurePreview, setInfrastructurePreview] = useState<{ data: Awaited<ReturnType<typeof readInfrastructureFile>>; pasteProjectId?: string } | null>(null)

  const resources = query?.workspace?.resources ?? emptyResources
  const canvasNotes = query?.workspace?.canvasNotes ?? emptyNotes
  const ready = Boolean(query?.workspace && !query.error)
  const passphraseDialogOpen = encryptExport || Boolean(decrypting)
  const canSearch = ready && !busy && !selection && !quickLog && !showTemplates && !comparing && !qrLink && !backupPreview && !confirmation && !showShortcuts && !pasting && !infrastructurePreview && !passphraseDialogOpen
  const today = localDate(new Date(now))
  const active = views[view]

  const restoreCanvasChange = useCallback(async (direction: HistoryDirection) => {
    if (!canSearch || commandPaletteOpen || restoringRef.current || dragStartRef.current !== null) return
    const change = nextCanvasChange(journalRef.current, direction)
    if (!change) return
    restoringRef.current = true
    setBusy(true)
    try {
      if (change.kind === 'resources') {
        const expected = direction === 'undo' ? change.after : change.before
        const target = direction === 'undo' ? change.before : change.after
        if (!await restoreResourceSnapshot(expected, target)) {
          journalRef.current = emptyCanvasJournal()
          setCanvasJournal(journalRef.current)
          setToast({ message: 'The workspace changed. Undo history was cleared.', error: true })
          return
        }
        setViewFocus(null)
      } else {
        positionsRef.current = direction === 'undo' ? change.before : change.after
        setPositions(positionsRef.current)
      }
      journalRef.current = advanceCanvasJournal(journalRef.current, direction)
      setCanvasJournal(journalRef.current)
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      restoringRef.current = false
      setBusy(false)
    }
  }, [canSearch, commandPaletteOpen])

  useEffect(() => {
    if (view !== 'topology' || !canSearch || commandPaletteOpen) return
    const handleHistoryShortcut = (event: KeyboardEvent) => {
      const direction = canvasHistoryShortcut(event)
      if (!direction || document.querySelector('dialog[open]')) return
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return
      event.preventDefault()
      void restoreCanvasChange(direction)
    }
    window.addEventListener('keydown', handleHistoryShortcut)
    return () => window.removeEventListener('keydown', handleHistoryShortcut)
  }, [view, canSearch, commandPaletteOpen, restoreCanvasChange])

  useEffect(() => {
    const syncView = () => { setView(getView()); window.scrollTo(0, 0) }
    window.addEventListener('hashchange', syncView)
    return () => window.removeEventListener('hashchange', syncView)
  }, [])

  useEffect(() => {
    let cancelled = false
    const openSnapshot = () => {
      const payload = snapshotFromHash(window.location.hash)
      if (!payload) return
      decodeSnapshot(payload)
        .then((snapshot) => { if (!cancelled) setSnapshotPreview(snapshot) })
        .catch(() => { if (!cancelled) setToast({ message: 'This snapshot link could not be opened.', error: true }) })
    }
    openSnapshot()
    window.addEventListener('hashchange', openSnapshot)
    return () => { cancelled = true; window.removeEventListener('hashchange', openSnapshot) }
  }, [])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return
      if (event.shiftKey) {
        if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'v' || event.repeat) return
        if (!canSearch || commandPaletteOpen || document.querySelector('dialog[open]')) return
        // Keep native paste-as-plain-text available in editors.
        if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return
        event.preventDefault()
        setPasting(true)
        return
      }
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      // Preserve the toggle-close when the palette itself is open, even if a
      // passphrase dialog is also open; otherwise that dialog would block it.
      if (commandPaletteOpen) {
        event.preventDefault()
        if (!event.repeat) setCommandPaletteOpen((open) => !open)
        return
      }
      if (event.target instanceof Element && event.target.closest('form, [contenteditable="true"]')) return
      // A passphrase (or any other non-palette) dialog blocks opening the palette.
      if (passphraseDialogOpen) return
      const hasBlockingDialog = Array.from(document.querySelectorAll('dialog[open]')).some((dialog) => !dialog.classList.contains('command-palette'))
      if (hasBlockingDialog) return
      if (!canSearch) return
      event.preventDefault()
      if (!event.repeat) setCommandPaletteOpen((open) => !open)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [canSearch, commandPaletteOpen, passphraseDialogOpen])

  useEffect(() => {
    if (!canSearch || commandPaletteOpen || !singleKeyShortcuts) return
    const handleShortcut = (event: KeyboardEvent) => {
      const key = workspaceShortcut(event, document.querySelector('dialog[open]') !== null, singleKeyShortcuts)
      if (!key) return
      if (key === 'L' && view !== 'topology') return
      event.preventDefault()
      if (key === '/') setCommandPaletteOpen(true)
      else if (key === '?') setShowShortcuts(true)
      else if (key === 'L') setCanvasLocked((locked) => !locked)
      else {
        setViewFocus(null)
        window.location.hash = key === 'N' ? 'projects' : viewShortcuts[key]
        if (key === 'N') setSelection({ resource: makeResource('project', today), existing: false })
        else document.getElementById('main-content')?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [canSearch, commandPaletteOpen, singleKeyShortcuts, today, view])

  useEffect(() => {
    const updateContext = () => { setNow(Date.now()); setPermission(notificationPermission()) }
    const timer = window.setInterval(updateContext, 60_000)
    window.addEventListener('focus', updateContext)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', updateContext) }
  }, [])

  useEffect(() => {
    if (query && !query.error && !query.workspace) {
      void initializeWorkspace().catch(() => setInitializationError(true))
    }
  }, [query])

  useEffect(() => {
    const syncReminders = (event: StorageEvent) => {
      if (event.storageArea !== localStorage || (event.key !== reminderPreferenceKey && event.key !== null)) return
      const enabled = readReminderPreference()
      remindersEnabledRef.current = enabled
      setRemindersEnabled(enabled)
    }
    window.addEventListener('storage', syncReminders)
    return () => window.removeEventListener('storage', syncReminders)
  }, [])

  useEffect(() => {
    if (permission !== 'granted' || !remindersEnabled) return
    void checkReminders(resources, today, language, () => remindersEnabledRef.current).catch((error: unknown) => {
      console.warn('StackAtlas could not display a renewal reminder.', error)
    })
  }, [permission, remindersEnabled, resources, today, language])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 5200)
    return () => window.clearTimeout(timer)
  }, [toast])

  function changeMode(mode: GraphMode) {
    setViewFocus(null)
    setGraphMode(mode)
    try {
      localStorage.setItem('stackatlas:graph-mode', mode)
    } catch {
      // The view remains usable when the browser blocks layout preferences.
    }
  }

  async function replace(replacement: WorkspaceReplacement, message: Message, confirmIfNotEmpty?: () => void) {
    setBusy(true)
    try {
      if (!await replaceWorkspace(replacement, Boolean(confirmIfNotEmpty))) {
        confirmIfNotEmpty?.()
        return false
      }
      clearCanvasHistory(true)
      setSelection(null)
      setViewFocus(null)
      setConfirmation((current) => { current?.after?.(); return null })
      setToast({ message })
      return true
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
      return false
    } finally {
      setBusy(false)
    }
  }

  function loadDemo() {
    if (!ready || busy) return
    const replacement = { resources: makeDemo(t) }
    void replace(replacement, 'Demo stack loaded', () => setConfirmation({
      title: 'Load the demo stack?',
      detail: 'This replaces all saved resources with the example stack. Export JSON first to keep a backup.',
      label: 'Replace workspace',
      replacement,
      message: 'Demo stack loaded',
    }))
  }

  async function changeMonthlyCap(cap?: number) {
    if (!ready || busy) return
    setBusy(true)
    try {
      await setMonthlyCap(cap)
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }

  async function changeCurrency(nextCurrency: Currency) {
    setBusy(true)
    try {
      await setWorkspaceCurrency(nextCurrency)
      clearCanvasHistory()
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }

  async function addTemplate(preset: (typeof presets)[number]) {
    if (!ready || busy) return
    setBusy(true)
    try {
      await appendWorkspaceResources(makePreset(preset, t))
      setShowTemplates(false)
      setToast({ message: 'Template added' })
      if (view !== 'projects') window.location.hash = 'projects'
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
      setShowTemplates(false)
    } finally {
      setBusy(false)
    }
  }

  function openTemplate(preset: (typeof presets)[number]) {
    if (!ready || busy) return
    const replacement = { resources: makePreset(preset, t) }
    setShowTemplates(false)
    void replace(replacement, 'Template opened', () => setConfirmation({
      title: 'Open this template as a new workspace?',
      detail: 'This replaces all saved resources with the {count} resources of the template. Export JSON first to keep a backup.',
      label: 'Replace workspace',
      replacement,
      message: 'Template opened',
    }))
  }

  async function confirmBackup(result: Backup, merge: boolean) {
    if (!backupPreview || busy) return
    setBusy(true)
    try {
      if (!await restoreBackup(backupPreview.current, result, merge)) {
        setToast({ message: 'The workspace changed. Open the backup again to review the latest changes.', error: true })
        return
      }
      clearCanvasHistory(!merge)
      setSelection(null)
      setViewFocus(null)
      setToast({ message: 'Workspace imported' })
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBackupPreview(null)
      setBusy(false)
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy || !ready || backupPreview || decrypting) return

    setBusy(true)
    try {
      const imported = await readBackup(file)
      setBackupPreview({ current: { resources, currency, canvasNotes }, backup: imported })
    } catch (error) {
      if (error instanceof EncryptedBackupError) {
        setDecrypting({ backup: error.backup, fileName: file.name })
        setDecryptPassphrase('')
        setDecryptError(null)
        return
      }
      setToast({ message: 'Import failed. {detail}', error: true, backupError: error })
    } finally {
      setBusy(false)
    }
  }

  async function confirmEncryptedImport() {
    if (!decrypting) return
    setBusy(true)
    try {
      const imported = await readBackupFile(new File([JSON.stringify(decrypting.backup)], decrypting.fileName, { type: 'application/json' }), decryptPassphrase)
      setBackupPreview({ current: { resources, currency, canvasNotes }, backup: imported })
      setDecrypting(null)
      setDecryptPassphrase('')
      setDecryptError(null)
    } catch (error) {
      if (error instanceof Error && (error.message === 'A passphrase is required.' || error.message === 'The passphrase is incorrect or the backup is corrupted.' || error.message === 'The encrypted backup is invalid.')) {
        setDecryptError(error.message as Message)
      } else {
        setToast({ message: 'Import failed. {detail}', error: true, backupError: error })
      }
    } finally {
      setBusy(false)
    }
  }

  async function importInfrastructure(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (file) await importInfrastructureFile(file)
  }

  async function importInfrastructureFile(file: File) {
    if (busy || !ready) return

    setBusy(true)
    try {
      setInfrastructurePreview({ data: await readInfrastructureFile(file, includeDev) })
    } catch (error) {
      setToast({ message: infrastructureErrorMessage(error), error: true })
    } finally {
      setBusy(false)
    }
  }

  async function confirmEncryptedExport() {
    if (!passphrase) { setPassphraseError('Enter a passphrase.'); return }
    if (passphrase !== passphraseConfirm) { setPassphraseError('Passphrases do not match.'); return }
    setBusy(true)
    try {
      await exportWorkspaceEncrypted(resources, currency, passphrase, canvasNotes)
      setEncryptExport(false)
      setPassphrase('')
      setPassphraseConfirm('')
      setPassphraseError(null)
      setToast({ message: 'Workspace exported (encrypted)' })
    } catch (error) {
      if (error instanceof Error && error.message === 'A passphrase is required.') setPassphraseError(error.message as Message)
      else setToast({ message: 'The browser could not encrypt this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }

  async function appendInfrastructure(additions: Resource[], projectId?: string) {
    if (busy) return
    setBusy(true)
    try {
      await appendWorkspaceResources(additions, projectId)
      setInfrastructurePreview(null)
      setToast({ message: 'Infrastructure added' })
      if (view !== 'projects') window.location.hash = 'projects'
    } catch {
      setInfrastructurePreview(null)
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }

  async function copyShareableLink() {
    if (!ready || busy) return
    try {
      const payload = await encodeSnapshot(resources, currency)
      await navigator.clipboard.writeText(snapshotUrl(payload))
      setToast({ message: 'Shareable link copied' })
    } catch (error) {
      setToast({
        message: error instanceof SnapshotTooLargeError
          ? 'This workspace is too large to share as a link. Export JSON instead.'
          : 'The browser could not copy the shareable link.',
        error: true,
      })
    }
  }

  async function showQrCode() {
    if (!ready || busy) return
    try {
      setQrLink(snapshotUrl(await encodeSnapshot(resources, currency)))
    } catch (error) {
      setToast({
        message: error instanceof SnapshotTooLargeError
          ? 'This workspace is too large for a QR code. Copy the shareable link or export JSON instead.'
          : 'The QR code could not be created.',
        error: true,
      })
    }
  }

  function dismissSnapshot() {
    setSnapshotPreview(null)
    window.history.replaceState(null, '', '#projects')
    setView('projects')
  }

  async function importSnapshot() {
    if (!snapshotPreview || busy) return
    const replacement = { resources: snapshotPreview.resources, currency: snapshotPreview.currency }
    // No pre-read of the rendered resources: replaceWorkspace
    // re-checks emptiness inside its read-write transaction, so data saved
    // after the preview opened (before the view reflects it) is kept intact
    // and surfaced via the confirmation callback instead of being replaced
    // without asking. The preview is dismissed only once the import lands.
    const imported = await replace(replacement, 'Workspace imported', () => setConfirmation({ title: 'Import this snapshot?', detail: 'This snapshot will replace your saved workspace with {count} resources in {currency}.', label: 'Import snapshot', replacement, message: 'Workspace imported', after: dismissSnapshot }))
    if (imported) dismissSnapshot()
  }

  function toggleReminders() {
    const enabled = !remindersEnabledRef.current
    remindersEnabledRef.current = enabled
    setRemindersEnabled(enabled)
    try { localStorage.setItem(reminderPreferenceKey, enabled ? 'on' : 'off') } catch { /* Keep the choice for this tab. */ }
  }

  async function enableNotifications() {
    if (typeof Notification === 'undefined') return
    try {
      setPermission(await Notification.requestPermission())
    } catch {
      setToast({ message: 'The browser could not enable notifications.', error: true })
    }
  }

  const handleDuplicateProject = useCallback(async (project: Project) => {
    if (!ready || busy) return
    setBusy(true)
    try {
      const cloned = await duplicateProject(project.id, t(' (Copy)'))
      setToast({ message: 'Project duplicated' })
      if (view === 'projects') setViewFocus({ view: 'projects', id: cloned.id })
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }, [busy, ready, t, view])

  const handleDuplicateResource = useCallback(async (resource: Resource, offsetPosition: { x: number; y: number }) => {
    if (!ready || busy) return
    setBusy(true)
    try {
      const cloned = await duplicateResource(resource.id, t(' (Copy)'))
      // The storage change owns undo/redo. Keep the offset for redo of the same ID.
      updatePositions((previous) => new Map(previous).set(cloned.id, offsetPosition))
      setViewFocus({ view: 'topology', id: cloned.id })
      setToast({ message: resource.kind === 'project' ? 'Project duplicated' : 'Resource duplicated' })
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }, [busy, ready, t])

  const changeNotes = useCallback((change: (notes: CanvasNote[]) => CanvasNote[]) => {
    void changeCanvasNotes(change).catch(() => setToast({ message: 'The browser could not update this workspace.', error: true }))
  }, [])

  const create = (kind: ResourceKind) => { if (ready) setSelection({ resource: makeResource(kind, today), existing: false }) }
  const inspect = (resource: Resource) => {
    if (viewFocus?.id !== resource.id) setViewFocus(null)
    setSelection({ resource, existing: true })
  }
  const focusCanvas = (resource: Resource) => {
    setViewFocus({ view: 'topology', id: resource.id })
    setSelection({ resource, existing: true })
    if (view !== 'topology') window.location.hash = 'topology'
  }
  const focusQueue = (project: Project) => {
    setSelection(null)
    setViewFocus({ view: 'projects', id: project.id })
    if (view !== 'projects') window.location.hash = 'projects'
  }
  function runCommand(action: CommandAction) {
    switch (action) {
      case 'new-project':
        create('project')
        break
      case 'new-domain':
        create('domain')
        break
      case 'new-database':
        create('database')
        break
      case 'new-service':
        create('service')
        break
      case 'new-subscription':
        create('subscription')
        break
      case 'export-json':
        exportWorkspace(resources, currency, canvasNotes)
        setToast({ message: 'Workspace exported' })
        break
      case 'toggle-theme':
        setTheme(nextTheme(theme))
        break
      case 'filter-expiring':
        setExpiringRenewalsOnly(true)
        setViewFocus(null)
        window.location.hash = 'renewals'
        break
    }
  }
  async function copyHandoff(project: Project) {
    try {
      await navigator.clipboard.writeText(formatHandoff(project, resources, today, language, t))
      setToast({ message: 'Handoff note copied' })
    } catch {
      setToast({ message: 'The browser could not copy the handoff note.', error: true })
    }
  }

  async function copyMarkdown(project: Project, options?: ProjectMarkdownOptions) {
    try {
      const markdown = formatProjectMarkdown(project, resources, today, language, t, { ...options, currency, money })
      await navigator.clipboard.writeText(markdown)
      setToast({ message: 'Markdown copied', error: false })
    } catch {
      setToast({ message: 'The browser could not copy the markdown.', error: true })
    }
  }

  function finishLog(project: Project) {
    setQuickLog(null)
    setNow(Date.now())
    if (selection?.resource.id === project.id) setSelection({ resource: project, existing: true })
    setToast({ message: 'Context saved' })
  }

  const screenProps = { resources, today, inspect }
  const canvasFocus = viewFocus?.view === 'topology' && resources.some(({ id }) => id === viewFocus.id) ? viewFocus : null
  // Credentials pasted into notes are flagged before anything is exported or shared.
  const secretFindings = useMemo(() => ready ? [...scanResources(resources), ...canvasNotes.flatMap((note) => {
    const kinds = findSecrets(note.text)
    return kinds.length ? [{ id: note.id, name: t("Note"), kinds }] : []
  })] : [], [ready, resources, canvasNotes, t])

  async function redactSecretNotes() {
    if (!ready || busy || !secretFindings.length) return
    setBusy(true)
    try {
      for (const { id } of secretFindings) {
        const resource = resources.find((item) => item.id === id)
        if (resource) await saveResource(redactResource(resource), resource, currency)
      }
      if (canvasNotes.some(note => findSecrets(note.text).length)) {
        await changeCanvasNotes(notes => notes.map(note => ({ ...note, text: redactSecrets(note.text) })))
      }
      setSelection(null)
      setToast({ message: 'Notes redacted' })
    } catch {
      setToast({ message: 'The browser could not update this workspace.', error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content" onClick={(event) => { event.preventDefault(); document.getElementById('main-content')?.focus() }}>{t('Skip to content')}</a>
      <aside className="sidebar">
        <a href="#projects" className="brand" onClick={() => setViewFocus(null)}>
          <img src={`${import.meta.env.BASE_URL}mark.svg`} alt="" width="36" height="36" />
          <div><span>StackAtlas</span><small>{t('Developer control plane')}</small></div>
        </a>
        <nav aria-label={t('Workspace')} className="workspace-nav">
          <div className="nav-label">{t('Workspace')}</div>
          {(Object.keys(views) as View[]).map((key) => {
            const { label, icon: Icon } = views[key]
            return <a key={key} href={`#${key}`} onClick={() => setViewFocus(null)} aria-current={view === key ? 'page' : undefined}><Icon size={17} strokeWidth={1.7} /><span>{t(label)}</span>{view === key && <ChevronRight className="nav-chevron" size={15} />}</a>
          })}
        </nav>
        <div className="sidebar-footer">
          <a className="source-link" href="https://github.com/brunnojob/stackatlas" target="_blank" rel="noreferrer">{t('View on GitHub')} <ArrowUpRight size={14} /></a>
          <div className="local-card"><HardDrive size={16} /><div><strong>{t('Browser storage')}</strong><small>IndexedDB <span className="local-dot" /></small></div></div>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="breadcrumb"><span>{t('Workspace')}</span><ChevronRight size={13} /><strong>{t(active.label)}</strong></div>
          <div className="top-actions">
            <button className="button command-trigger" type="button" disabled={!canSearch} onClick={() => setCommandPaletteOpen(true)}
              aria-label={t('Quick search')} aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
              <Search size={14} aria-hidden /><span>{t('Search')}</span><kbd className="kbd mono" aria-hidden>⌘/Ctrl+K</kbd>
            </button>
            <button type="button" className="button" disabled={!canSearch} onClick={() => setShowShortcuts(true)}
              aria-label={t('Keyboard shortcuts')} aria-haspopup="dialog" aria-keyshortcuts={singleKeyShortcuts ? '?' : undefined}>
              <Keyboard size={15} aria-hidden />{t('Shortcuts')}
            </button>
            <div className="preferences">
              <label className="preference"><SunMoon size={15} aria-hidden />
                <select value={themePreference} aria-label={t('Theme')} onChange={(event) => setTheme(event.target.value as ThemePreference)}>
                  {themePreferences.map((value) => <option key={value} value={value}>{t(themeLabels[value])}</option>)}
                </select>
              </label>
              <label className="preference"><Languages size={15} aria-hidden />
                <select value={language} aria-label={t('Language')} onChange={(event) => setLanguage(event.target.value as Language)}>
                  <option value="en" lang="en">EN</option>
                  <option value="pt-BR" lang="pt-BR">PT-BR</option>
                </select>
              </label>
            </div>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => setShowTemplates(true)}>{t('Workspace templates')}</button>
            <button className="button demo-button" type="button" disabled={!ready || busy} onClick={loadDemo}><FlaskConical size={15} />{t('Load Demo Stack')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => { exportWorkspace(resources, currency, canvasNotes); setToast({ message: 'Workspace exported' }) }}><ArrowDownToLine size={15} />{t('Export JSON')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => void copyShareableLink()}><Link2 size={15} />{t('Copy shareable link')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => void showQrCode()}><QrCode size={15} />{t('Show QR code')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => { setEncryptExport(true); setPassphrase(''); setPassphraseConfirm(''); setPassphraseError(null) }}>{t('Export encrypted JSON')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => input.current?.click()}><ArrowUpToLine size={15} />{t('Import JSON')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => setComparing(true)}><ArrowLeftRight size={15} />{t('Compare snapshots')}</button>
            <input ref={input} className="hidden" type="file" accept=".json,application/json" aria-label={t('Choose JSON backup')} onChange={(event) => void importFile(event)} />
            <button className="button" type="button" disabled={!ready || busy} onClick={() => infrastructureInput.current?.click()}><ArrowUpToLine size={15} />{t('Import infrastructure')}</button>
            <button className="button" type="button" disabled={!ready || busy} onClick={() => setPasting(true)} aria-keyshortcuts="Control+Shift+V Meta+Shift+V"><ClipboardPaste size={15} />{t('Paste configuration')}</button>
            <label className="checkbox-row"><input type="checkbox" checked={includeDev} onChange={(event) => setIncludeDev(event.target.checked)} /> {t('Include manifest dev dependencies and scripts')}</label>
            <input ref={infrastructureInput} className="hidden" type="file" aria-label={t('Choose infrastructure file')} onChange={(event) => void importInfrastructure(event)} />
            <button className="button reset-button" type="button" disabled={!ready || busy} onClick={() => setConfirmation({ title: 'Reset the workspace?', detail: 'This clears all resources, canvas notes and reminder history in this browser. Export JSON first to keep a backup.', label: 'Reset workspace', replacement: { resources: [] }, message: 'Workspace reset', destructive: true })}><RotateCcw size={14} />{t('Reset')}</button>
          </div>
        </header>
        <main id="main-content" className="main-content" tabIndex={-1} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const file = event.dataTransfer.files?.[0]; if (file) void importInfrastructureFile(file) }}>
          <header className="page-header">
            <div>
              <h1>{t(active.title)}</h1>
              <p>{t(active.description)}</p>
            </div>
            {ready && (view === 'projects' || view === 'databases'
              ? <button type="button" className="button primary" onClick={() => create(view === 'projects' ? 'project' : 'database')}><Plus size={17} />{t(view === 'projects' ? 'Add project' : 'Add database')}</button>
              : <AddMenu create={create} />)}
          </header>
          {ready && snapshotPreview && <section className="panel notice snapshot-banner" role="status" aria-label={t('Shared snapshot')}>
            <div>
              <strong>{t('Shared snapshot')}</strong>
              <p>{t('This link contains {count} resources in {currency}. Preview it here first — nothing is saved until you import it.', { count: snapshotPreview.resources.length, currency: snapshotPreview.currency })}</p>
              {snapshotPreview.resources.some((resource) => resource.kind === 'project') &&
                <p>{snapshotPreview.resources.filter((resource) => resource.kind === 'project').map((resource) => resource.name).join(' · ')}</p>}
            </div>
            <div className="confirm-actions">
              <button type="button" className="button" disabled={busy} onClick={dismissSnapshot}>{t('Dismiss')}</button>
              <button type="button" className="button primary" disabled={busy} onClick={importSnapshot}>{t('Import into workspace')}</button>
            </div>
          </section>}
          {ready && <SecretWarning findings={secretFindings} onRedact={() => void redactSecretNotes()} />}
          {!ready && !query?.error && !initializationError && <div className="panel notice" role="status">{t('Opening browser storage…')}</div>}
          {!ready && (query?.error || initializationError) && <div className="panel notice" role="alert">{t('IndexedDB could not open. Check your browser’s site storage settings and reload.')}</div>}
          {ready && view === 'topology' && <>
            <Topology {...screenProps} canvasNotes={canvasNotes} changeNotes={changeNotes} mode={canvasFocus ? 'graph' : graphMode} setMode={changeMode} create={create}
              duplicateProject={handleDuplicateProject} duplicateResource={handleDuplicateResource} duplicateDisabled={busy}
              focus={canvasFocus} selectedId={selection?.existing ? selection.resource.id : canvasFocus?.id}
              locked={canvasLocked} toggleLock={() => setCanvasLocked((locked) => !locked)}
              positions={positions} updatePositions={updatePositions} dragging={dragging} beginDrag={beginDrag} finishDrag={finishDrag}
              canUndo={canSearch && !dragging && canvasJournal.past.length > 0} canRedo={canSearch && !dragging && canvasJournal.future.length > 0}
              undo={() => void restoreCanvasChange('undo')} redo={() => void restoreCanvasChange('redo')}
              loadStarterTemplate={() => setShowTemplates(true)} />
            <TopologyStats resources={resources} today={today} />
            <WorkspaceOverview {...screenProps} />
          </>}
          {ready && view === 'renewals' && <Renewals {...screenProps} create={create} notifications={permission} enableNotifications={() => void enableNotifications()}
            remindersEnabled={remindersEnabled} toggleReminders={toggleReminders}
            monthlyCap={query?.workspace?.monthlyCap} changeMonthlyCap={(cap) => void changeMonthlyCap(cap)}
            changeCurrency={(nextCurrency) => void changeCurrency(nextCurrency)} currencyDisabled={busy}
            filterExpiring={expiringRenewalsOnly} clearExpiringFilter={() => setExpiringRenewalsOnly(false)} />}
          {ready && view === 'projects' && <ExecutionQueue resources={resources} queueOrder={query?.workspace?.queueOrder} reorderProject={reorderQueueProject} today={today} now={now} create={() => create('project')}
            focusCanvas={focusCanvas} logContext={setQuickLog} copyHandoff={copyHandoff}
            copyMarkdown={copyMarkdown} duplicateProject={handleDuplicateProject} duplicateDisabled={busy} focus={viewFocus?.view === 'projects' ? viewFocus : null}
            loadStarterTemplate={() => setShowTemplates(true)} />}
          {ready && view === 'databases' && <DatabaseMap {...screenProps} create={create} />}
        </main>
        <OfflineStatus />
      </div>
      {selection && <ResourceDrawer key={selection.resource.kind === 'project' ? `${selection.resource.id}:${selection.resource.updatedAt ?? ''}` : selection.resource.id}
        {...selection} resources={resources} today={today} now={now} focusQueue={focusQueue} logContext={setQuickLog} focusCanvas={focusCanvas}
        close={() => setSelection(null)}
        save={async (resource, editCurrency) => { await saveResource(resource, selection.existing ? selection.resource : null, editCurrency); setSelection(null); setToast({ message: 'Resource saved' }) }}
        remove={async (id) => { await deleteResource(id); setSelection(null); setToast({ message: 'Resource deleted' }) }} />}
      {quickLog && <QuickContext project={quickLog} resources={resources} close={() => setQuickLog(null)} saved={finishLog} />}
      {showShortcuts && <Modal close={() => setShowShortcuts(false)} labelledBy="shortcuts-heading">
        <header><h2 id="shortcuts-heading">{t('Keyboard shortcuts')}</h2><CloseButton onClick={() => setShowShortcuts(false)} /></header>
        <p>{t('Single-key shortcuts pause while you are typing or a dialog is open.')}</p>
        <label className="checkbox-row">
          <input type="checkbox" checked={singleKeyShortcuts} onChange={(event) => {
            const enabled = event.target.checked
            setSingleKeyShortcuts(enabled)
            try { localStorage.setItem(shortcutPreference, enabled ? 'on' : 'off') } catch { /* Session-only when storage is blocked. */ }
          }} />{t('Enable single-key shortcuts')}
        </label>
        <dl className="shortcut-guide">
          {shortcutGuide.map(({ key, label }) => <div key={key}><dt><kbd className="kbd mono">{key}</kbd></dt><dd>{t(label)}</dd></div>)}
          <div><dt><kbd className="kbd mono">⌘/Ctrl+K</kbd></dt><dd>{t('Quick search')}</dd></div>
          <div><dt><kbd className="kbd mono">⌘/Ctrl+D</kbd></dt><dd>{t('Duplicate selected node')}</dd></div>
        </dl>
      </Modal>}
      {showTemplates && <Modal close={() => { if (!busy) setShowTemplates(false) }} labelledBy="template-heading">
        <header><h2 id="template-heading">{t('Workspace templates')}</h2><CloseButton onClick={() => { if (!busy) setShowTemplates(false) }} /></header>
        <p>{t('Add an example project to your workspace, or open it as a new workspace. Costs are illustrative.')}</p>
        <ul className="template-list">{presets.map((preset) => {
          const summary = presetSummary(preset, t)
          const headingId = `template-${preset.slug}`
          return <li key={preset.slug} aria-labelledby={headingId}>
            <div><h3 id={headingId}>{t(preset.label)}</h3><span className="template-summary">{t('{count} resources · {amount} / month', { count: summary.count, amount: money(summary.monthly) })}</span></div>
            <div className="tag-row">{summary.tags.map((tag) => <span className="node-tag" key={tag}>{tag}</span>)}</div>
            <div className="confirm-actions template-actions">
              <button className="button" type="button" aria-describedby={headingId} disabled={busy} onClick={() => void addTemplate(preset)}>{t('Add to workspace')}</button>
              <button className="button" type="button" aria-describedby={headingId} disabled={busy} onClick={() => openTemplate(preset)}>{t('Open as new workspace')}</button>
            </div>
          </li>
        })}</ul>
      </Modal>}
      {canSearch && commandPaletteOpen && <Suspense fallback={null}>
        <CommandPalette resources={resources} onClose={() => setCommandPaletteOpen(false)} onSelectQueue={focusQueue} onSelectTopology={focusCanvas} onAction={runCommand} />
      </Suspense>}
      {pasting && <InfrastructurePaste includeDev={includeDev} close={() => setPasting(false)} preview={(result) => {
        setPasting(false)
        setInfrastructurePreview({
          data: result,
          pasteProjectId: resources.find((resource) => resource.kind === 'project' && resource.id === viewFocus?.id)?.id ?? '',
        })
      }} />}
      {infrastructurePreview && <InfrastructurePreview preview={infrastructurePreview.data}
        projects={infrastructurePreview.pasteProjectId === undefined ? undefined : resources.filter((resource) => resource.kind === 'project')}
        initialProjectId={infrastructurePreview.pasteProjectId} busy={busy} close={() => { if (!busy) setInfrastructurePreview(null) }} add={(additions, projectId) => void appendInfrastructure(additions, projectId)} />}
      {comparing && <CompareSnapshots current={{ resources, currency }} close={() => setComparing(false)} />}
      {qrLink && <SnapshotQr link={qrLink} close={() => setQrLink(null)} />}
      {backupPreview && <BackupPreview {...backupPreview} busy={busy} close={() => { if (!busy) setBackupPreview(null) }} confirm={confirmBackup} />}
      {confirmation && <Modal close={() => { if (!busy) setConfirmation(null) }} labelledBy="confirm-heading">
        <header><h2 id="confirm-heading">{t(confirmation.title)}</h2><CloseButton onClick={() => { if (!busy) setConfirmation(null) }} /></header>
        <p>{t(confirmation.detail, { count: confirmation.replacement.resources.length, currency: confirmation.replacement.currency ?? currency })}</p>
        <div className="confirm-actions"><button type="button" className="button" autoFocus disabled={busy} onClick={() => setConfirmation(null)}>{t('Cancel')}</button><button type="button" className={confirmation.destructive ? 'button danger' : 'button primary'} disabled={busy} onClick={() => void replace(confirmation.replacement, confirmation.message)}>{t(confirmation.label)}</button></div>
      </Modal>}
      {encryptExport && <Modal close={() => { if (!busy) { setEncryptExport(false); setPassphraseError(null) } }} labelledBy="encrypt-heading">
        <header><h2 id="encrypt-heading">{t('Export encrypted backup')}</h2><CloseButton onClick={() => { if (!busy) { setEncryptExport(false); setPassphraseError(null) } }} /></header>
        <p>{t('Encrypt this backup with a passphrase. Keep the passphrase safe: it cannot be recovered, and the backup cannot be decrypted without it.')}</p>
        <label className="field"><span>{t('Passphrase')}</span><input type="password" autoComplete="new-password" value={passphrase} disabled={busy} onChange={(event) => { setPassphrase(event.target.value); setPassphraseError(null) }} /></label>
        <label className="field"><span>{t('Confirm passphrase')}</span><input type="password" autoComplete="new-password" value={passphraseConfirm} disabled={busy} onChange={(event) => { setPassphraseConfirm(event.target.value); setPassphraseError(null) }} /></label>
        {passphraseError && <p className="notice" role="alert">{t(passphraseError)}</p>}
        <div className="confirm-actions"><button type="button" className="button" disabled={busy} onClick={() => { setEncryptExport(false); setPassphraseError(null) }}>{t('Cancel')}</button><button type="button" className="button primary" disabled={busy} onClick={() => void confirmEncryptedExport()}>{t('Export encrypted JSON')}</button></div>
      </Modal>}
      {decrypting && <Modal close={() => { if (!busy) { setDecrypting(null); setDecryptError(null) } }} labelledBy="decrypt-heading">
        <header><h2 id="decrypt-heading">{t('Decrypt backup')}</h2><CloseButton onClick={() => { if (!busy) { setDecrypting(null); setDecryptError(null) } }} /></header>
        <p>{t('This backup is encrypted. Enter the passphrase to decrypt it.')}</p>
        <p className="muted">{decrypting.fileName}</p>
        <label className="field"><span>{t('Passphrase')}</span><input type="password" autoComplete="current-password" value={decryptPassphrase} disabled={busy} onChange={(event) => { setDecryptPassphrase(event.target.value); setDecryptError(null) }} /></label>
        {decryptError && <p className="notice" role="alert">{t(decryptError)}</p>}
        <div className="confirm-actions"><button type="button" className="button" disabled={busy} onClick={() => { setDecrypting(null); setDecryptError(null) }}>{t('Cancel')}</button><button type="button" className="button primary" disabled={busy} onClick={() => void confirmEncryptedImport()}>{t('Preview backup')}</button></div>
      </Modal>}
      {toast && <div className="toast" role={toast.error ? 'alert' : 'status'}>{!toast.error && <Check size={17} />}<span>{t(toast.message, { detail: describeBackupError(toast.backupError, t) })}</span><CloseButton onClick={() => setToast(null)} /></div>}
    </div>
  )
}
