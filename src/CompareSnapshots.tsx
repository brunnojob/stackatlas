import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeftRight, ArrowRight } from 'lucide-react'
import type { Backup } from './backupDiff'
import { describeBackupError, EncryptedBackupError, readBackup } from './files'
import { displayChoice, type Message } from './i18n'
import { kindLabels, nodeStatusLabels, type Currency, type NodeStatus, type Resource } from './model'
import { usePreferences } from './preferences'
import { CloseButton, KindIcon, Modal } from './ui'
import { compareWorkspaces, type Connection } from './workspaceDiff'

type Side = { name: string; backup: Backup } | null
type Position = 'before' | 'after'
type Tone = 'added' | 'removed' | 'modified'

const fieldLabels: Record<string, Message> = {
  name: 'Name', notes: 'Notes', status: 'Status', stack: 'Stack', repository: 'Repository URL', nextSteps: 'Next step',
  pauseReason: 'Pause reason', activity: 'Activity', registrar: 'Registrar', expiresOn: 'Domain expiry date', autoRenew: 'Auto-renew',
  nameservers: 'Nameservers', sslExpiresOn: 'SSL expiry date',
  annualCost: 'Annual cost', engine: 'Engine', environment: 'Environment', provider: 'Provider', cycle: 'Billing cycle',
  amount: 'Amount', billsOn: 'Next billing date', serviceType: 'Service type', url: 'Endpoint URL', nodeStatus: 'Node status',
  eolDate: 'EOL date',
  costTags: 'Cost tags',
}
const choices = new Set(['status', 'engine', 'environment', 'cycle', 'serviceType', 'nodeStatus'])

/** Compares two backups, or one with the saved workspace. It only reads: nothing is imported or stored. */
export function CompareSnapshots({ current, close }: { current: Backup; close: () => void }) {
  const { t, language, date } = usePreferences()
  // An empty side stands for the saved workspace.
  const [before, setBefore] = useState<Side>(null)
  const [after, setAfter] = useState<Side>(null)
  const requests = useRef({ before: 0, after: 0 })
  const [loading, setLoading] = useState({ before: false, after: false })
  const [error, setError] = useState<{ name: string; cause: unknown } | null>(null)
  const left = before?.backup ?? current, right = after?.backup ?? current
  const diff = useMemo(() => before || after ? compareWorkspaces(left, right) : null, [before, after, left, right])

  // Otherwise a file dropped beside a slot would open in place of the app.
  useEffect(() => {
    const keepPage = (event: DragEvent) => event.preventDefault()
    window.addEventListener('dragover', keepPage)
    window.addEventListener('drop', keepPage)
    return () => {
      window.removeEventListener('dragover', keepPage)
      window.removeEventListener('drop', keepPage)
    }
  }, [])

  async function choose(file: File | undefined, position: Position) {
    if (!file) return
    const request = ++requests.current[position]
    const set = position === 'before' ? setBefore : setAfter
    setLoading((current) => ({ ...current, [position]: true }))
    setError(null)
    try {
      const backup = await readBackup(file)
      if (request === requests.current[position]) set({ name: file.name, backup })
    } catch (cause) {
      if (request === requests.current[position]) setError({ name: file.name, cause })
    } finally {
      if (request === requests.current[position]) setLoading((current) => ({ ...current, [position]: false }))
    }
  }

  function clear(position: Position) {
    requests.current[position]++
    setLoading((current) => ({ ...current, [position]: false }))
    setError(null)
    if (position === 'before') setBefore(null)
    else setAfter(null)
  }

  const show = (field: string, value: unknown, currency: Currency) => {
    if (value === undefined || value === '') return '—'
    if (field === 'activity' && Array.isArray(value)) {
      const activity = value as NonNullable<Extract<Resource, { kind: 'project' }>['activity']>
      return activity.length ? <ul>{activity.map(({ at, summary, completedStep }, index) =>
        <li key={index}><time dateTime={at}>{date(at.slice(0, 10))}</time>{' · '}{summary}{completedStep && <div>{completedStep}</div>}</li>
      )}</ul> : '—'
    }
    if (typeof value === 'boolean') return t(value ? 'On' : 'Off')
    if (typeof value === 'number') return new Intl.NumberFormat(language === 'pt-BR' ? 'pt-BR' : 'en-US', { style: 'currency', currency }).format(value)
    if ((field === 'nameservers' || field === 'costTags') && Array.isArray(value)) return value.join(', ')
    const text = String(value)
    if (field === 'expiresOn' || field === 'sslExpiresOn' || field === 'billsOn' || field === 'eolDate') return date(text)
    if (field === 'nodeStatus' && Object.hasOwn(nodeStatusLabels, text)) return t(nodeStatusLabels[text as NodeStatus])
    return choices.has(field) ? t(text === 'Synced' ? 'Live' : text as Message) : text
  }

  return (
    <Modal close={close} labelledBy="compare-heading" className="modal confirm-modal compare-modal">
      <header><h2 id="compare-heading">{t('Compare snapshots')}</h2><CloseButton onClick={close} /></header>
      <p>{t('Choose or drop JSON backups. They are read in this browser only, and your workspace stays as it is.')}</p>
      <div className="compare-sides">
        <Slot title={t('Before')} side={before} choose={(file) => void choose(file, 'before')} clear={() => clear('before')} />
        <button type="button" className="icon-button" title={t('Swap sides')} aria-label={t('Swap sides')} disabled={!diff || loading.before || loading.after} onClick={() => { setBefore(after); setAfter(before) }}><ArrowLeftRight size={17} /></button>
        <Slot title={t('After')} side={after} choose={(file) => void choose(file, 'after')} clear={() => clear('after')} />
      </div>
      {error && <p className="notice" role="alert">{t('Could not read {name}.', { name: error.name })} {error.cause instanceof EncryptedBackupError
        ? t('Encrypted backups cannot be compared. Use a plain JSON export.') : describeBackupError(error.cause, t)}</p>}
      <div aria-live="polite">
        {diff && (diff.identical ? <p className="compare-identical">{t('No differences found.')}</p> : <>
          <p className="compare-summary">
            <span data-change="added">+ {diff.added.length + diff.connections.added.length} {t('Added')}</span>
            <span data-change="removed">− {diff.removed.length + diff.connections.removed.length} {t('Removed')}</span>
            <span data-change="modified">~ {diff.modified.length + diff.connections.relabeled.length} {t('Modified')}</span>
          </p>
          {left.currency !== right.currency && <p className="notice">{t('Workspace currency')} · {left.currency} → {right.currency}</p>}
        </>)}
      </div>
      {diff && !diff.identical && <>
        <Resources tone="added" title={t('Added resources')} items={diff.added} />
        <Resources tone="removed" title={t('Removed resources')} items={diff.removed} />
        {diff.modified.length > 0 && <Section tone="modified" title={t('Modified resources')} count={diff.modified.length}>
          {diff.modified.map(({ after: item, fields }) => <li key={item.id}>
            <ResourceName resource={item} />
            <table>
              <thead><tr><th scope="col">{t('Field')}</th><th scope="col">{t('Before')}</th><th scope="col">{t('After')}</th></tr></thead>
              <tbody>{fields.map(({ field, before: old, after: value }) => <tr key={field}>
                <th scope="row">{fieldLabels[field] ? t(fieldLabels[field]) : displayChoice(field, t)}</th>
                <td>{show(field, old, left.currency)}</td><td>{show(field, value, right.currency)}</td>
              </tr>)}</tbody>
            </table>
          </li>)}
        </Section>}
        <Connections tone="added" title={t('Added connections')} items={diff.connections.added} />
        <Connections tone="removed" title={t('Removed connections')} items={diff.connections.removed} />
        <Connections tone="modified" title={t('Relabeled connections')} items={diff.connections.relabeled} />
      </>}
    </Modal>
  )
}

function Slot({ title, side, choose, clear }: { title: string; side: Side; choose: (file: File | undefined) => void; clear: () => void }) {
  const { t } = usePreferences()
  const id = useId()
  return (
    <div className="compare-side" role="group" aria-labelledby={id} onDrop={(event) => choose(event.dataTransfer.files[0])}>
      <strong id={id}>{title}</strong>
      <span className="compare-source">{side?.name ?? t('Current workspace')}</span>
      <div>
        <label className="button">{t('Choose file')}<input type="file" className="sr-only" accept=".json,application/json" onChange={(event) => { choose(event.target.files?.[0]); event.target.value = '' }} /></label>
        {side && <button type="button" className="button" onClick={clear}>{t('Use current workspace')}</button>}
      </div>
    </div>
  )
}

function Section({ tone, title, count, children }: { tone: Tone; title: string; count: number; children: ReactNode }) {
  return <section className="compare-section" data-change={tone}><h3>{title} <span className="panel-count mono">{count}</span></h3><ul>{children}</ul></section>
}

function ResourceName({ resource }: { resource: Resource }) {
  const { t } = usePreferences()
  return <div className="compare-resource"><KindIcon kind={resource.kind} /><span className="mono">{resource.name}</span><small>{t(kindLabels[resource.kind].name)}</small></div>
}

function Resources({ tone, title, items }: { tone: Tone; title: string; items: Resource[] }) {
  if (!items.length) return null
  return <Section tone={tone} title={title} count={items.length}>{items.map((item) => <li key={item.id}><ResourceName resource={item} /></li>)}</Section>
}

function Connections({ tone, title, items }: { tone: Tone; title: string; items: Connection[] }) {
  if (!items.length) return null
  return <Section tone={tone} title={title} count={items.length}>{items.map(({ id, from, to, before, after }) => <li key={id} className="compare-connection">
    <span className="mono">{from}</span><ArrowRight size={13} aria-hidden /><span className="mono">{to}</span>
    {tone === 'modified' ? <small>{before ?? '—'} → {after ?? '—'}</small> : (before ?? after) && <small>{before ?? after}</small>}
  </li>)}</Section>
}
