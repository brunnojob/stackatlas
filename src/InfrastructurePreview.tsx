import { useState } from 'react'
import { kindLabels, environments, resourceNameLimit, type Project, type Resource, type Service } from './model'
import { InfrastructureImportError, makeInfrastructureMembers, makeInfrastructureResources, parsePastedInfrastructure, type InfrastructureErrorCode, type readInfrastructureFile } from './infrastructureImport'
import { usePreferences } from './preferences'
import type { Message } from './i18n'
import { CloseButton, KindIcon, Modal } from './ui'

const errorMessages: Record<InfrastructureErrorCode, Message> = {
  'file-size': 'Choose an infrastructure file under 1 MiB.',
  syntax: 'The infrastructure file could not be parsed.',
  format: 'Choose a Terraform v4 state (.tfstate) or configuration (.tf), Docker Compose YAML, Kubernetes manifest, Helm values.yaml, Dockerfile, nginx.conf, Caddyfile, package.json, pyproject.toml, .env.example, Procfile, supervisord.conf, SQL (.sql), Prisma, Drizzle or SQLAlchemy schema file, or a PaaS config (vercel.json, netlify.toml, fly.toml, render.yaml, railway.json).',
  empty: 'No supported resources were found.',
  'node-limit': 'Import at most 100 resources at a time.',
}

export function infrastructureErrorMessage(error: unknown): Message {
  return error instanceof InfrastructureImportError ? errorMessages[error.code] : 'The infrastructure file could not be read.'
}

export function InfrastructurePaste({ close, preview, includeDev }: {
  includeDev: boolean
  close: () => void
  preview: (result: Awaited<ReturnType<typeof parsePastedInfrastructure>>) => void
}) {
  const { t } = usePreferences()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<Message | null>(null)
  const cancel = () => { if (!reading) close() }

  return <Modal close={cancel} labelledBy="paste-heading">
    <header>
      <h2 id="paste-heading">{t('Paste configuration')}</h2>
      <CloseButton onClick={cancel} />
    </header>
    <p>{t('Paste .env, package.json, pyproject.toml, Dockerfile, Docker Compose, Kubernetes or Helm, nginx.conf or Caddyfile or PaaS config, Procfile or supervisord.conf text. Only variable names are used from .env files.')}</p>
    <form onSubmit={async (event) => {
      event.preventDefault()
      if (reading) return
      setReading(true)
      try {
        preview(await parsePastedInfrastructure(event.currentTarget.configText.value, includeDev))
      } catch (cause) {
        setError(infrastructureErrorMessage(cause))
        setReading(false)
      }
    }}>
      <label className="field">{t('Configuration text')}
        <textarea name="configText" autoFocus autoComplete="off" spellCheck={false} autoCapitalize="off" required rows={6} readOnly={reading} />
      </label>
      {error && <p role="alert" className="warning-text">{t(error)}</p>}
      <div className="confirm-actions">
        <button type="button" className="button" onClick={cancel} disabled={reading}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={reading}>{t('Preview infrastructure import')}</button>
      </div>
    </form>
  </Modal>
}

export function InfrastructurePreview({ preview, busy, close, add, projects, initialProjectId }: {
  preview: Awaited<ReturnType<typeof readInfrastructureFile>>
  busy: boolean
  close: () => void
  add: (resources: Resource[], projectId?: string) => void
  projects?: Project[]
  initialProjectId?: string
}) {
  const { t } = usePreferences()
  const [projectName, setProjectName] = useState(preview.projectName ?? (preview.stack === 'Terraform' ? t('Terraform project') : preview.stack === 'Docker Compose' ? t('Compose project') : preview.stack === 'Helm' ? t('Helm project') : t('Imported project')))
  const [destination, setDestination] = useState(initialProjectId ?? '')
  const [environment, setEnvironment] = useState<Service['environment']>('Local')
  const portsNote = (ports: string) => t('Ports: {ports}', { ports })
  const tablesNote = (tables: string) => t('Tables: {tables}', { tables })
  const runtimeNote = (tags: string) => t('Runtime tags: {tags}', { tags })
  const upstreamNote = (upstreams: string) => t('Upstreams: {upstreams}', { upstreams })
  const imagesNote = (images: string) => t('Images: {images}', { images })
  const cleanName = projectName.trim()
  const destinationExists = projects?.some((project) => project.id === destination)
  return <Modal close={close} labelledBy="infrastructure-preview-heading">
    <header>
      <h2 id="infrastructure-preview-heading">{t('Preview infrastructure import')}</h2>
      <CloseButton onClick={close} />
    </header>
    <p>{destination
      ? t('Adds {count} linked resources to the selected project. Imported statuses start as paused.', { count: preview.nodes.length })
      : t('Adds a project and {count} linked resources. Existing entries stay unchanged. Imported statuses start as paused.', { count: preview.nodes.length })}</p>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (busy) return
      if (destination) {
        if (destinationExists) add(makeInfrastructureMembers(preview.nodes, environment, portsNote, tablesNote, runtimeNote, upstreamNote, imagesNote), destination)
      } else if (cleanName && cleanName.length <= resourceNameLimit) {
        add(makeInfrastructureResources(preview.nodes, cleanName, preview.stack, environment, portsNote, tablesNote, runtimeNote, upstreamNote, imagesNote))
      }
    }}>
      <div className="field-grid">
        {!!projects?.length && <label className="field">{t('Destination project')}<select value={destination} onChange={(event) => setDestination(event.target.value)}>
          <option value="">{t('Create a project')}</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>}
        {!destination && <label className="field">{t('Project name')}<input value={projectName} onChange={(event) => setProjectName(event.target.value)} maxLength={resourceNameLimit} required /></label>}
        <label className="field">{t('Environment')}<select value={environment} onChange={(event) => setEnvironment(event.target.value as Service['environment'])}>
          {environments.map((value) => <option key={value} value={value}>{t(value)}</option>)}
        </select></label>
      </div>
      <ul className="infrastructure-preview-list" aria-label={t('Resources to import')} tabIndex={0}>
        {preview.nodes.map((node, index) => <li key={index}><KindIcon kind={node.kind} /> <span>{node.name}</span> <small>{t(kindLabels[node.kind].name)}{node.ports && ` · ${portsNote(node.ports.join(', '))}`}{node.images && ` · ${imagesNote(node.images.join(', '))}`}{node.tables && ` · ${tablesNote(node.tables.join(', '))}`}{node.runtimeTags && ` · ${runtimeNote(node.runtimeTags.join(', '))}`}{node.upstreams && ` · ${upstreamNote(node.upstreams.join(', '))}`}</small></li>)}
      </ul>
      <div className="confirm-actions">
        <button type="button" className="button" autoFocus disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button type="submit" className="button primary" disabled={busy || (destination ? !destinationExists : !cleanName)}>{t('Add to workspace')}</button>
      </div>
    </form>
  </Modal>
}
