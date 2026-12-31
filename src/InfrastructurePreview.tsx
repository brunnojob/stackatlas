import { useState } from 'react'
import { kindLabels, environments, resourceNameLimit, type Project, type Resource, type Service } from './model'
import { InfrastructureImportError, isPastedDependencyManifest, makeInfrastructureMembers, makeInfrastructureResources, parsePastedInfrastructure, type InfrastructureErrorCode, type readInfrastructureFile } from './infrastructureImport'
import { usePreferences } from './preferences'
import type { Message } from './i18n'
import { CloseButton, KindIcon, Modal } from './ui'

const errorMessages: Record<InfrastructureErrorCode, Message> = {
  'file-size': 'Choose an infrastructure file under 1 MiB.',
  syntax: 'The infrastructure file could not be parsed.',
  format: 'Choose a Terraform v4 state (.tfstate), Docker Compose YAML, Dockerfile, package.json, pyproject.toml, .env.example, Prisma, Drizzle or SQLAlchemy schema file.',
  empty: 'No supported resources were found.',
  'node-limit': 'Import at most 100 resources at a time.',
}

export function infrastructureErrorMessage(error: unknown): Message {
  return error instanceof InfrastructureImportError ? errorMessages[error.code] : 'The infrastructure file could not be read.'
}

export function InfrastructurePaste({ close, preview }: {
  close: () => void
  preview: (result: Awaited<ReturnType<typeof parsePastedInfrastructure>>, sourceText: string, includeDev: boolean) => void
}) {
  const { t } = usePreferences()
  const [reading, setReading] = useState(false)
  const [manifestInput, setManifestInput] = useState(false)
  const [includeDev, setIncludeDev] = useState(false)
  const [error, setError] = useState<Message | null>(null)
  const cancel = () => { if (!reading) close() }

  return <Modal close={cancel} labelledBy="paste-heading">
    <header>
      <h2 id="paste-heading">{t('Paste configuration')}</h2>
      <CloseButton onClick={cancel} />
    </header>
    <p>{t('Paste .env, package.json, pyproject.toml, Dockerfile or Docker Compose text. Only variable names are used from .env files.')}</p>
    <form onSubmit={async (event) => {
      event.preventDefault()
      if (reading) return
      const text = event.currentTarget.configText.value
      const isManifest = isPastedDependencyManifest(text)
      const effectiveIncludeDev = isManifest && includeDev
      setReading(true)
      try {
        preview(await parsePastedInfrastructure(text, { includeDev: effectiveIncludeDev }), text, effectiveIncludeDev)
      } catch (cause) {
        if (!effectiveIncludeDev && cause instanceof InfrastructureImportError && cause.code === 'empty' && isManifest) {
          try {
            await parsePastedInfrastructure(text, { includeDev: true })
            setError('Only dev dependencies were found. Enable Include dev dependencies to preview them.')
            setReading(false)
            return
          } catch {
            // Fall through to the original empty error when dev dependencies are also empty.
          }
        }
        setError(infrastructureErrorMessage(cause))
        setReading(false)
      }
    }}>
      <label className="field">{t('Configuration text')}
        <textarea name="configText" autoFocus autoComplete="off" spellCheck={false} autoCapitalize="off" required rows={6} readOnly={reading} onChange={(event) => {
          const isManifest = isPastedDependencyManifest(event.target.value)
          setManifestInput(isManifest)
          if (!isManifest) setIncludeDev(false)
          setError(null)
        }} />
      </label>
      {manifestInput && <label className="checkbox-row">
        <input type="checkbox" checked={includeDev} disabled={reading} onChange={(event) => { setIncludeDev(event.target.checked); setError(null) }} />
        {t('Include dev dependencies')}
      </label>}
      {error && <p role="alert" className="warning-text">{t(error)}</p>}
      <div className="confirm-actions">
        <button type="button" className="button" onClick={cancel} disabled={reading}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={reading}>{t('Preview infrastructure import')}</button>
      </div>
    </form>
  </Modal>
}

export function InfrastructurePreview({ preview, busy, close, add, projects, initialProjectId, includeDev = false, onIncludeDevChange }: {
  preview: Awaited<ReturnType<typeof readInfrastructureFile>> | null
  busy: boolean
  close: () => void
  add: (resources: Resource[], projectId?: string) => void
  projects?: Project[]
  initialProjectId?: string
  includeDev?: boolean
  onIncludeDevChange?: (includeDev: boolean) => Promise<Awaited<ReturnType<typeof readInfrastructureFile>> | null>
}) {
  const { t } = usePreferences()
  const [projectName, setProjectName] = useState(preview?.projectName ?? (preview?.stack === 'Terraform' ? t('Terraform project') : preview?.stack === 'Docker Compose' ? t('Compose project') : t('Imported project')))
  const [nameEdited, setNameEdited] = useState(false)
  const [destination, setDestination] = useState(initialProjectId ?? '')
  const [environment, setEnvironment] = useState<Service['environment']>('Local')
  const [updating, setUpdating] = useState(false)
  const [toggleError, setToggleError] = useState<Message | null>(null)
  const portsNote = (ports: string) => t('Ports: {ports}', { ports })
  const tablesNote = (tables: string) => t('Tables: {tables}', { tables })
  const cleanName = projectName.trim()
  const destinationExists = projects?.some((project) => project.id === destination)
  const cancel = () => { if (!busy && !updating) close() }

  async function toggleIncludeDev(next: boolean) {
    if (!onIncludeDevChange || busy || updating) return
    setUpdating(true)
    setToggleError(null)
    try {
      const updated = await onIncludeDevChange(next)
      if (!nameEdited && updated?.projectName) setProjectName(updated.projectName)
    } catch (cause) {
      setToggleError(infrastructureErrorMessage(cause))
    } finally {
      setUpdating(false)
    }
  }

  return <Modal close={cancel} labelledBy="infrastructure-preview-heading">
    <header>
      <h2 id="infrastructure-preview-heading">{t('Preview infrastructure import')}</h2>
      <CloseButton onClick={cancel} />
    </header>
    {preview
      ? <p>{destination
        ? t('Adds {count} linked resources to the selected project. Imported statuses start as paused.', { count: preview.nodes.length })
        : t('Adds a project and {count} linked resources. Existing entries stay unchanged. Imported statuses start as paused.', { count: preview.nodes.length })}</p>
      : <p role="status">{t('Only dev dependencies were found. Enable Include dev dependencies to preview them.')}</p>}
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy || updating || !preview) return
      if (destination) {
        if (destinationExists) add(makeInfrastructureMembers(preview.nodes, environment, portsNote, tablesNote), destination)
      } else if (cleanName && cleanName.length <= resourceNameLimit) {
        add(makeInfrastructureResources(preview.nodes, cleanName, preview.stack, environment, portsNote, tablesNote))
      }
    }}>
      <div className="field-grid">
        {!!projects?.length && <label className="field">{t('Destination project')}<select value={destination} onChange={(event) => setDestination(event.target.value)}>
          <option value="">{t('Create a project')}</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>}
        {!destination && <label className="field">{t('Project name')}<input value={projectName} onChange={(event) => { setProjectName(event.target.value); setNameEdited(true) }} maxLength={resourceNameLimit} required /></label>}
        <label className="field">{t('Environment')}<select value={environment} onChange={(event) => setEnvironment(event.target.value as Service['environment'])}>
          {environments.map((value) => <option key={value} value={value}>{t(value)}</option>)}
        </select></label>
      </div>
      {onIncludeDevChange && <label className="checkbox-row">
        <input type="checkbox" checked={includeDev} disabled={busy || updating} onChange={(event) => void toggleIncludeDev(event.target.checked)} />
        {t('Include dev dependencies')}
      </label>}
      {toggleError && <p role="alert" className="warning-text">{t(toggleError)}</p>}
      {preview && !destination && <p><strong>{t('Stack')}:</strong> {preview.stack}</p>}
      {preview && preview.nodes.length > 0 && <ul className="infrastructure-preview-list" aria-label={t('Resources to import')} tabIndex={0}>
        {preview.nodes.map((node, index) => <li key={index}><KindIcon kind={node.kind} /> <span>{node.name}</span> <small>{t(kindLabels[node.kind].name)}{node.ports && ` · ${portsNote(node.ports.join(', '))}`}{node.tables && ` · ${tablesNote(node.tables.join(', '))}`}</small></li>)}
      </ul>}
      <div className="confirm-actions">
        <button type="button" className="button" autoFocus disabled={busy || updating} onClick={cancel}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={busy || updating || !preview || (destination ? !destinationExists : !cleanName)}>{t('Add to workspace')}</button>
      </div>
    </form>
  </Modal>
}
