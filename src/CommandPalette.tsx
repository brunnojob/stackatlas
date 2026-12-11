import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowDownToLine, FolderKanban, Network, Plus, Search, SunMoon, Timer, Zap, type LucideIcon } from 'lucide-react'
import { byRecentActivity, kindLabels, type Project, type Resource } from './model'
import { displayChoice } from './i18n'
import { usePreferences } from './preferences'
import { CloseButton, KindIcon, Modal } from './ui'

export type CommandAction = 'new-project' | 'export-json' | 'toggle-theme' | 'filter-expiring'

type ActionItem = {
  key: string
  category: 'Actions'
  name: string
  type: string
  domain: string
  keywords: string[]
  action: CommandAction
  icon: LucideIcon
}

type QueueItem = {
  key: string
  category: 'Execution Queue'
  name: string
  type: string
  domain: string
  keywords: string[]
  originalItem: Project
}

type TopologyItem = {
  key: string
  category: 'Topology'
  name: string
  type: string
  domain: string
  keywords: string[]
  originalItem: Resource
}

type PaletteItem = ActionItem | QueueItem | TopologyItem

function fuzzyScore(value: string, query: string) {
  const text = value.toLocaleLowerCase()
  const direct = text.indexOf(query)
  if (direct >= 0) return direct

  let cursor = 0
  let gaps = 0
  for (const char of query) {
    const found = text.indexOf(char, cursor)
    if (found < 0) return null
    gaps += found - cursor
    cursor = found + 1
  }
  return 100 + gaps
}

function bestScore(item: PaletteItem, query: string) {
  const fields = [item.name, item.type, item.domain, ...item.keywords]
  let best: number | null = null
  for (const field of fields) {
    const score = fuzzyScore(field, query)
    if (score !== null && (best === null || score < best)) best = score
  }
  return best
}

function ItemIcon({ item }: { item: PaletteItem }) {
  if ('action' in item) {
    const Icon = item.icon
    return <span className="command-action-icon"><Icon size={15} strokeWidth={1.8} aria-hidden /></span>
  }
  return <KindIcon kind={item.originalItem.kind} />
}

function CategoryIcon({ category }: { category: PaletteItem['category'] }) {
  if (category === 'Execution Queue') return <FolderKanban size={12} aria-hidden />
  if (category === 'Topology') return <Network size={12} aria-hidden />
  return <Zap size={12} aria-hidden />
}

export default function CommandPalette({ resources, onClose, onSelectQueue, onSelectTopology, onAction }: {
  resources: Resource[]
  onClose: () => void
  onSelectQueue: (project: Project) => void
  onSelectTopology: (resource: Resource) => void
  onAction: (action: CommandAction) => void
}) {
  const { t } = usePreferences()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const actionItems = useMemo<ActionItem[]>(() => [
    {
      key: 'action:new-project',
      category: 'Actions',
      name: t('New Project'),
      type: t('Create a project and open its editor.'),
      domain: '',
      keywords: [t('New project'), t('Add project'), 'create'],
      action: 'new-project',
      icon: Plus,
    },
    {
      key: 'action:export-json',
      category: 'Actions',
      name: t('Export Backup JSON'),
      type: t('Download all saved projects and resources as JSON.'),
      domain: '',
      keywords: [t('Export JSON'), t('Backup'), 'download'],
      action: 'export-json',
      icon: ArrowDownToLine,
    },
    {
      key: 'action:toggle-theme',
      category: 'Actions',
      name: t('Toggle Theme'),
      type: t('Switch between light and dark themes.'),
      domain: '',
      keywords: [t('Theme'), 'light', 'dark', 'appearance'],
      action: 'toggle-theme',
      icon: SunMoon,
    },
    {
      key: 'action:filter-expiring',
      category: 'Actions',
      name: t('Filter Expiring Soon'),
      type: t('Show renewals due within 14 days.'),
      domain: '',
      keywords: [t('Expiring soon'), t('Domains & Subscriptions'), 'renewals', 'due'],
      action: 'filter-expiring',
      icon: Timer,
    },
  ], [t])

  const items = useMemo<PaletteItem[]>(() => {
    const domainsByProject = new Map<string, string[]>()
    for (const resource of resources) {
      if (resource.kind === 'domain' && resource.projectId) {
        const list = domainsByProject.get(resource.projectId) ?? []
        list.push(resource.name)
        domainsByProject.set(resource.projectId, list)
      }
    }

    const queueItems: QueueItem[] = resources
      .filter((resource): resource is Project => resource.kind === 'project')
      .sort(byRecentActivity)
      .map((project) => {
        const status = t(project.status === 'Synced' ? 'Live' : project.status)
        const activity = project.activity?.flatMap((entry) => [entry.summary, entry.completedStep ?? '']) ?? []
        return {
          key: `queue:${project.id}`,
          category: 'Execution Queue',
          name: project.name,
          type: project.stack ? `${status} · ${project.stack}` : status,
          domain: domainsByProject.get(project.id)?.join(', ') ?? '',
          keywords: [project.name, status, project.stack, project.repository, project.nextSteps, project.pauseReason ?? '', ...activity],
          originalItem: project,
        }
      })

    const topologyItems: TopologyItem[] = resources.map((resource) => {
      const kindName = t(kindLabels[resource.kind].name)
      let type = kindName
      let domain = ''
      const keywords = [resource.name, kindName, resource.notes]

      switch (resource.kind) {
        case 'domain':
          type = `${kindName} · ${resource.registrar}`
          domain = resource.name
          keywords.push(resource.registrar)
          break
        case 'project':
          type = resource.stack ? `${kindName} · ${resource.stack}` : kindName
          domain = domainsByProject.get(resource.id)?.join(', ') ?? ''
          keywords.push(resource.stack, resource.nextSteps, resource.pauseReason ?? '')
          break
        case 'database':
          type = `${kindName} · ${displayChoice(resource.engine, t)} (${t(resource.environment)})`
          keywords.push(resource.engine, resource.environment)
          break
        case 'service':
          type = `${kindName} · ${t(resource.serviceType)} (${t(resource.environment)})`
          keywords.push(resource.serviceType, resource.environment)
          break
        case 'subscription':
          type = `${kindName} · ${resource.provider}`
          keywords.push(resource.provider, resource.cycle)
          break
      }

      return {
        key: `topology:${resource.id}`,
        category: 'Topology',
        name: resource.name,
        type,
        domain,
        keywords,
        originalItem: resource,
      }
    })

    return [...actionItems, ...queueItems, ...topologyItems]
  }, [actionItems, resources, t])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return items
    const matches: { item: PaletteItem; score: number; order: number }[] = []
    items.forEach((item, order) => {
      const score = bestScore(item, normalized)
      if (score !== null) matches.push({ item, score, order })
    })
    return matches
      .sort((a, b) => a.score - b.score || a.order - b.order)
      .map(({ item }) => item)
  }, [items, query])

  const clampedIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : 0

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-index="${clampedIndex}"]`)
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [clampedIndex, filtered])

  function handleSelect(item: PaletteItem) {
    onClose()
    if ('action' in item) {
      onAction(item.action)
    } else if (item.category === 'Execution Queue') {
      onSelectQueue(item.originalItem)
    } else {
      onSelectTopology(item.originalItem)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (!filtered.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((clampedIndex + 1) % filtered.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((clampedIndex - 1 + filtered.length) % filtered.length)
    } else if (event.key === 'Enter') {
      const selected = filtered[clampedIndex]
      if (!selected) return
      event.preventDefault()
      handleSelect(selected)
    }
  }

  const activeItem = filtered[clampedIndex]

  return (
    <Modal close={onClose} labelledBy="command-palette-heading" className="modal command-palette">
      <h2 id="command-palette-heading" className="sr-only">{t('Quick search')}</h2>
      <div className="command-search">
        <Search size={16} aria-hidden />
        <input
          ref={inputRef}
          role="combobox"
          type="text"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('Search projects, domains, databases, tasks, or actions…')}
          aria-label={t('Search projects, domains, databases, tasks, or actions…')}
          aria-autocomplete="list"
          aria-controls="command-palette-results"
          aria-expanded={filtered.length > 0}
          aria-activedescendant={activeItem ? `command-option-${activeItem.key}` : undefined}
        />
        <CloseButton onClick={onClose} />
      </div>
      {filtered.length === 0 && <p className="command-empty" role="status">{t('No matching commands or resources.')}</p>}
      <div ref={listRef} id="command-palette-results" role="listbox" aria-label={t('Search results')} className="command-results" hidden={!filtered.length}>
        {filtered.map((item, index) => {
          const isActive = index === clampedIndex
          return (
            <button
              key={item.key}
              id={`command-option-${item.key}`}
              type="button"
              role="option"
              tabIndex={-1}
              data-index={index}
              aria-selected={isActive}
              className={isActive ? 'command-item active' : 'command-item'}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => handleSelect(item)}
            >
              <ItemIcon item={item} />
              <div className="command-item-main">
                <div className="command-item-title">
                  <span className="mono">{item.name}</span>
                  {item.domain && item.domain !== item.name && (
                    <span className="command-item-domain mono">{item.domain}</span>
                  )}
                </div>
                <div className="command-item-meta">{item.type}</div>
              </div>
              <span className="command-category">
                <CategoryIcon category={item.category} />
                <span>{t(item.category)}</span>
              </span>
            </button>
          )
        })}
      </div>
      <footer className="command-footer">
        <span><kbd className="kbd mono">↑↓</kbd> {t('Navigate')}</span>
        <span><kbd className="kbd mono">↵</kbd> {t('Select')}</span>
        <span><kbd className="kbd mono">Esc</kbd> {t('Close')}</span>
      </footer>
    </Modal>
  )
}
