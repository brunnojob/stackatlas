import { useEffect, useRef, type ReactNode } from 'react'
import { Box, CircleAlert, CircleCheck, Database as DatabaseIcon, Globe2, Layers3, Pause, Server, Timer, X, Zap } from 'lucide-react'
import type { ResourceKind, Status } from './model'
import { usePreferences } from './preferences'

export const kindIcons = { domain: Globe2, project: Box, database: DatabaseIcon, service: Server, subscription: Layers3 }

const statusIcons = {
  Healthy: CircleCheck,
  Synced: CircleCheck,
  Live: CircleCheck,
  'Expiring soon': Timer,
  Critical: CircleAlert,
  'In progress': Zap,
  Paused: Pause,
}

export function KindIcon({ kind }: { kind: ResourceKind }) {
  const Icon = kindIcons[kind]
  return <span className="kind-icon" data-kind={kind}><Icon size={17} strokeWidth={1.7} aria-hidden /></span>
}

export function Badge({ status }: { status: Status }) {
  const { t } = usePreferences()
  const Icon = statusIcons[status]
  const tone = status === 'Healthy' || status === 'Synced' || status === 'Live' ? 'good'
    : status === 'Critical' ? 'critical' : status === 'Paused' ? 'muted'
      : status === 'Expiring soon' ? 'warning' : 'progress'
  return <span className="badge" data-tone={tone}><Icon size={11} strokeWidth={2} aria-hidden />{t(status)}</span>
}

export function Modal({ children, close, labelledBy, drawer = false, className }: {
  children: ReactNode
  close: () => void
  labelledBy: string
  drawer?: boolean
  className?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return (
    <dialog ref={dialog} aria-labelledby={labelledBy} className={className ?? (drawer ? 'modal drawer' : 'modal confirm-modal')}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <div className="modal-content">
        {children}
      </div>
    </dialog>
  )
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  const { t } = usePreferences()
  return <button type="button" className="icon-button close-button" onClick={onClick} aria-label={t('Close')}><X size={19} /></button>
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon">{icon}</span><h2>{title}</h2>{children}</div>
}
