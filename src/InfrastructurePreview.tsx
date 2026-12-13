import { useState } from 'react'
import { kindLabels, environments, resourceNameLimit, type Resource, type Service } from './model'
import { InfrastructureImportError, makeInfrastructureResources, type InfrastructureErrorCode, type readInfrastructureFile } from './infrastructureImport'
import { usePreferences } from './preferences'
import type { Message } from './i18n'
import { CloseButton, KindIcon, Modal } from './ui'

const errorMessages: Record<InfrastructureErrorCode, Message> = {
  'file-size': 'Choose an infrastructure file under 1 MiB.',
  syntax: 'The infrastructure file could not be parsed.',
  format: 'Choose a Terraform v4 state (.tfstate), Docker Compose YAML, package.json or .env.example file.',
  empty: 'No supported resources were found.',
  'node-limit': 'Import at most 100 resources at a time.',
}

export function infrastructureErrorMessage(error: unknown): Message {
  return error instanceof InfrastructureImportError ? errorMessages[error.code] : 'The infrastructure file could not be read.'
}

export function InfrastructurePreview({ preview, busy, close, add }: {
  preview: Awaited<ReturnType<typeof readInfrastructureFile>>
  busy: boolean
  close: () => void
  add: (resources: Resource[]) => void
}) {
  const { t } = usePreferences()
  const [projectName, setProjectName] = useState(preview.projectName ?? (preview.stack === 'Terraform' ? t('Terraform project') : preview.stack === 'Docker Compose' ? t('Compose project') : t('Imported project')))
  const [environment, setEnvironment] = useState<Service['environment']>('Local')
  const cleanName = projectName.trim()
  return <Modal close={close} labelledBy="infrastructure-preview-heading">
    <header>
      <h2 id="infrastructure-preview-heading">{t('Preview infrastructure import')}</h2>
      <CloseButton onClick={close} />
    </header>
    <p>{t('Adds a project and {count} linked resources. Existing entries stay unchanged. Imported statuses start as paused.', { count: preview.nodes.length })}</p>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy || !cleanName || cleanName.length > resourceNameLimit) return
      add(makeInfrastructureResources(preview.nodes, cleanName, preview.stack, environment))
    }}>
      <div className="field-grid">
        <label className="field">{t('Project name')}<input value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={resourceNameLimit} required /></label>
        <label className="field">{t('Environment')}<select value={environment} onChange={(event) => setEnvironment(event.target.value as Service['environment'])}>
          {environments.map((value) => <option key={value} value={value}>{t(value)}</option>)}
        </select></label>
      </div>
      <ul className="infrastructure-preview-list" aria-label={t('Resources to import')} tabIndex={0}>
        {preview.nodes.map((node, index) => <li key={index}><KindIcon kind={node.kind} /> <span>{node.name}</span> <small>{t(kindLabels[node.kind].name)}</small></li>)}
      </ul>
      <div className="confirm-actions">
        <button type="button" className="button" autoFocus disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={!cleanName || busy}>{t('Add to workspace')}</button>
      </div>
    </form>
  </Modal>
}
