import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Activity } from 'lucide-react'
import { checkEndpoint, resourceEndpoint, type EndpointResult } from './health'
import type { Resource } from './model'
import { usePreferences } from './preferences'

type Check = { state: 'checking' } | EndpointResult

export function EndpointHealth({ resource }: { resource: Resource }) {
  const { t } = usePreferences()
  const url = resourceEndpoint(resource)
  const [check, setCheck] = useState<Check | null>(null)
  const controller = useRef<AbortController | null>(null)

  useEffect(() => () => controller.current?.abort(), [])

  if (!url) return null
  const endpoint = url

  async function run(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    controller.current?.abort()
    const next = new AbortController()
    controller.current = next
    setCheck({ state: 'checking' })
    try {
      const result = await checkEndpoint(endpoint, { signal: next.signal })
      if (!next.signal.aborted) setCheck(result)
    } catch {
      if (!next.signal.aborted) setCheck({ state: 'unreachable', latencyMs: 0 })
    }
  }

  return (
    <div className="endpoint-health">
      <button type="button" className="button endpoint-check nodrag nopan" disabled={check?.state === 'checking'}
        aria-label={t('Check the status of {name}', { name: resource.name })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
        }}
        onClick={(event) => void run(event)}>
        <Activity size={13} aria-hidden />{t(check?.state === 'checking' ? 'Checking…' : 'Check Status')}
      </button>
      {check && check.state !== 'checking' && <span className="endpoint-badge mono" data-state={check.state} role="status" aria-live="polite">
        {t(check.state === 'online' ? 'Online' : check.state === 'cors' ? 'CORS restricted' : 'Unreachable')} · {check.latencyMs} ms
      </span>}
    </div>
  )
}
