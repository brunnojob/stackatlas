import { ShieldAlert } from 'lucide-react'
import { usePreferences } from './preferences'
import type { SecretFinding } from './secretScan'

/** Non-blocking warning shown when node notes look like they hold credentials. */
export function SecretWarning({ findings, onRedact }: { findings: SecretFinding[]; onRedact: () => void }) {
  const { t } = usePreferences()
  if (!findings.length) return null
  const kinds = [...new Set(findings.flatMap((finding) => finding.kinds))].map((kind) => t(kind)).join(', ')
  return (
    <section className="panel notice secret-warning" role="status" aria-label={t('Possible credentials')}>
      <div>
        <strong><ShieldAlert size={13} aria-hidden />{t('Possible credentials in notes')}</strong>
        <p>{t('{count} notes may contain secrets ({kinds}). Redact them before exporting or sharing a snapshot.', { count: findings.length, kinds })}</p>
        <p className="mono">{findings.map(({ name }) => name).join(' · ')}</p>
      </div>
      <div className="confirm-actions">
        <button type="button" className="button primary" onClick={onRedact}>{t('Redact')}</button>
      </div>
    </section>
  )
}
