import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { FolderKanban, Network, Search } from 'lucide-react'
import { byRecentActivity, kindLabels, type Project, type Resource } from './model'
import { displayChoice } from './i18n'
import { usePreferences } from './preferences'
import { CloseButton, KindIcon, Modal } from './ui'

type SearchableItem =
  | {
      key: string
      category: 'Execution Queue'
      name: string
      type: string
      domain: string
      originalItem: Project
    }
  | {
      key: string
      category: 'Topology'
      name: string
      type: string
      domain: string
      originalItem: Resource
    }

export default function CommandPalette({ resources, onClose, onSelectQueue, onSelectTopology }: {
  resources: Resource[]
  onClose: () => void
  onSelectQueue: (project: Project) => void
  onSelectTopology: (resource: Resource) => void
}) {
  const { t } = usePreferences()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const items = useMemo<SearchableItem[]>(() => {
    const domainsByProject = new Map<string, string[]>()
    for (const resource of resources) {
      if (resource.kind === 'domain' && resource.projectId) {
        const list = domainsByProject.get(resource.projectId) ?? []
        list.push(resource.name)
        domainsByProject.set(resource.projectId, list)
      }
    }

    const queueItems: SearchableItem[] = resources
      .filter((resource): resource is Project => resource.kind === 'project')
      .sort(byRecentActivity)
      .map((project) => {
        const status = t(project.status === 'Synced' ? 'Live' : project.status)
        return {
          key: `queue:${project.id}`,
          category: 'Execution Queue',
          name: project.name,
          type: project.stack ? `${status} · ${project.stack}` : status,
          domain: domainsByProject.get(project.id)?.join(', ') ?? '',
          originalItem: project,
        }
      })

    const topologyItems: SearchableItem[] = resources.map((resource) => {
      const kindName = t(kindLabels[resource.kind].name)
      let type = kindName
      let domain = ''

      switch (resource.kind) {
        case 'domain':
          type = `${kindName} · ${resource.registrar}`
          domain = resource.name
          break
        case 'project':
          type = resource.stack ? `${kindName} · ${resource.stack}` : kindName
          domain = domainsByProject.get(resource.id)?.join(', ') ?? ''
          break
        case 'database':
          type = `${kindName} · ${displayChoice(resource.engine, t)} (${t(resource.environment)})`
          break
        case 'service':
          type = `${kindName} · ${t(resource.serviceType)} (${t(resource.environment)})`
          break
        case 'subscription':
          type = `${kindName} · ${resource.provider}`
          break
      }

      return {
        key: `topology:${resource.id}`,
        category: 'Topology',
        name: resource.name,
        type,
        domain,
        originalItem: resource,
      }
    })

    return [...queueItems, ...topologyItems]
  }, [resources, t])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return items
    return items.filter((item) => (
      item.name.toLocaleLowerCase().includes(normalized)
      || item.type.toLocaleLowerCase().includes(normalized)
      || item.domain.toLocaleLowerCase().includes(normalized)
      || t(kindLabels[item.originalItem.kind].name).toLocaleLowerCase().includes(normalized)
    ))
  }, [items, query, t])

  const clampedIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : 0

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-index="${clampedIndex}"]`)
    activeEl?.scrollIntoView({ block: 'nearest' })
  }, [clampedIndex, filtered])

  function handleSelect(item: SearchableItem) {
    onClose()
    if (item.category === 'Execution Queue') {
      onSelectQueue(item.originalItem)
    } else {
      onSelectTopology(item.originalItem)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !filtered.length) return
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
          placeholder={t('Search projects, nodes, types, or domains…')}
          aria-label={t('Search projects, nodes, types, or domains…')}
          aria-autocomplete="list"
          aria-controls="command-palette-results"
          aria-expanded={filtered.length > 0}
          aria-activedescendant={activeItem ? `command-option-${activeItem.key}` : undefined}
        />
        <CloseButton onClick={onClose} />
      </div>
      {filtered.length === 0 && <p className="command-empty" role="status">{t('No matching projects or topology nodes.')}</p>}
      <div ref={listRef} id="command-palette-results" role="listbox" aria-label={t('Search results')} className="command-results" hidden={!filtered.length}>
        {filtered.map((item, index) => {
          const isActive = index === clampedIndex
          const kind = item.originalItem.kind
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
              <KindIcon kind={kind} />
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
                {item.category === 'Execution Queue' ? <FolderKanban size={12} aria-hidden /> : <Network size={12} aria-hidden />}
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
