import type { ReactNode } from 'react'
import { Button } from './Button'

export function LoadingState({ label = 'Загрузка…' }: { label?: string }) {
  return (
    <div className="ui-loading" role="status">
      <span className="ui-spinner" aria-hidden="true" />
      {label}
    </div>
  )
}

type StateProps = { title: string; description?: string; action?: ReactNode }

export function EmptyState({ title, description, action }: StateProps) {
  return (
    <section className="ui-state">
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {action && <div className="ui-state__action">{action}</div>}
    </section>
  )
}

export function ErrorState({
  title = 'Не удалось загрузить данные',
  description = 'Попробуйте ещё раз.',
  onRetry,
  retrying = false,
}: Omit<StateProps, 'action' | 'title'> & {
  title?: string
  onRetry?: () => void
  retrying?: boolean
}) {
  return (
    <section className="ui-state ui-state--error">
      <div role="alert">
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      {onRetry && (
        <div className="ui-state__action">
          <Button variant="secondary" onClick={onRetry} loading={retrying}>
            Повторить
          </Button>
        </div>
      )}
    </section>
  )
}
