import { useMemo, useState } from 'react'
import { backupDiff, mergeBackup, type Backup } from './backupDiff'
import { noteDiff } from './canvasNotes'
import { usePreferences } from './preferences'
import { CloseButton, Modal } from './ui'

export function BackupPreview({ current, backup, busy, close, confirm }: {
  current: Backup
  backup: Backup
  busy: boolean
  close: () => void
  confirm: (result: Backup, merge: boolean) => void
}) {
  const { t } = usePreferences()
  const merged = useMemo(() => mergeBackup(current, backup), [current, backup])
  const [replace, setReplace] = useState(false)
  const canMerge = typeof merged !== 'string'
  const merge = canMerge && !replace
  const result = merge ? merged : backup
  const canConfirm = merge || replace
  const { projects, nodes, links } = useMemo(() => backupDiff(current.resources, result.resources), [current, result])
  const notes = noteDiff(current.canvasNotes, result.canvasNotes)
  return (
    <Modal close={close} labelledBy="backup-heading" className="modal confirm-modal backup-preview">
      <header><h2 id="backup-heading">{t('Import this backup?')}</h2><CloseButton onClick={close} /></header>
      <fieldset disabled={busy}>
        <legend className="sr-only">{t('Import mode')}</legend>
        <label><input type="radio" name="restore" checked={merge} disabled={!canMerge} onChange={() => setReplace(false)} />{t('Merge')}</label>
        <label><input type="radio" name="restore" checked={replace} onChange={() => setReplace(true)} />{t('Replace')}</label>
      </fieldset>
      {!canMerge && <p className="notice">{t(merged)} {t('Select Replace to use the backup below.')}</p>}
      <p>{merge
        ? t('Keep local-only resources. Matching IDs take the backup version, including history and links.')
        : t('Replace all saved resources and clear reminder history.')}</p>
      <div aria-live="polite" aria-atomic="true">
        <table>
          <thead><tr><th scope="col">{t('Resource')}</th><th scope="col">{t('Added')}</th><th scope="col">{t('Updated')}</th><th scope="col">{t('Removed')}</th></tr></thead>
          <tbody>
            <tr><th scope="row">{t('Projects')}</th><td>{projects.added}</td><td>{projects.updated}</td><td>{projects.removed}</td></tr>
            <tr><th scope="row">{t('Other nodes')}</th><td>{nodes.added}</td><td>{nodes.updated}</td><td>{nodes.removed}</td></tr>
            <tr><th scope="row">{t('Links')}</th><td>{links.added}</td><td>—</td><td>{links.removed}</td></tr>
            {notes.added + notes.updated + notes.removed > 0 &&
              <tr><th scope="row">{t('Canvas notes')}</th><td>{notes.added}</td><td>{notes.updated}</td><td>{notes.removed}</td></tr>}
          </tbody>
        </table>
        <p>{t('After import, {count} resources in {currency}.', { count: result.resources.length, currency: result.currency })}</p>
        {current.currency !== result.currency && <p className="notice">{t('Workspace currency')} · {current.currency} → {result.currency}</p>}
      </div>
      <div className="confirm-actions">
        <button type="button" className="button" autoFocus disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button type="button" className={merge ? 'button primary' : 'button danger'} disabled={busy || !canConfirm} onClick={() => { if (canConfirm) confirm(result, merge) }}>{t(merge ? 'Merge' : 'Replace workspace')}</button>
      </div>
    </Modal>
  )
}
