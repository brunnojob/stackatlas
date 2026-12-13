import type { Resource } from './model'

export type EndpointState = 'online' | 'unreachable' | 'cors'
export type EndpointResult = { state: EndpointState; latencyMs: number }
export type EndpointCheckOptions = { signal?: AbortSignal; timeoutMs?: number }

export const endpointTimeoutMs = 8000

function now() {
  return typeof performance === 'undefined' ? Date.now() : performance.now()
}

export function httpsUrl(value: string | undefined | null) {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

export function resourceEndpoint(resource: Resource) {
  if (resource.kind === 'service') return httpsUrl(resource.url)
  if (resource.kind === 'project') return httpsUrl(resource.repository)
  return null
}

export async function checkEndpoint(value: string, { signal, timeoutMs = endpointTimeoutMs }: EndpointCheckOptions = {}): Promise<EndpointResult> {
  const url = httpsUrl(value)
  if (!url) throw new Error('An HTTPS URL is required.')

  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, timeoutMs)
  const started = now()
  const latency = () => Math.max(0, Math.round(now() - started))

  const request = (mode: RequestMode) => fetch(url, {
    method: 'GET',
    mode,
    cache: 'no-store',
    redirect: 'follow',
    credentials: 'omit',
    signal: controller.signal,
  })

  try {
    try {
      const response = await request('cors')
      return { state: response.ok ? 'online' : 'unreachable', latencyMs: latency() }
    } catch {
      if (controller.signal.aborted) return { state: 'unreachable', latencyMs: latency() }
      try {
        await request('no-cors')
        return { state: 'cors', latencyMs: latency() }
      } catch {
        return { state: 'unreachable', latencyMs: latency() }
      }
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
