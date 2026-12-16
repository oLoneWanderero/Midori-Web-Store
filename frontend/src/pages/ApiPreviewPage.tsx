import { useQuery } from '@tanstack/react-query'
import { healthQuery } from '../shared/api/health'
import type { HealthCheck } from '../shared/api/health'
import { ApiError } from '../shared/api/errors'
import { Button, ErrorState, LoadingState } from '../shared/ui'
import './ui-preview.css'

function HealthStatus({ check, title }: { check: HealthCheck; title: string }) {
  const result = useQuery(healthQuery(check))
  return (
    <section className="ui-preview__stack" aria-label={title}>
      <h2>{title}</h2>
      {result.isFetching ? (
        <LoadingState label="Проверяем подключение…" />
      ) : result.isError ? (
        <ErrorState
          title="Подключение недоступно"
          description={
            result.error instanceof ApiError && result.error.code === 'UNAVAILABLE'
              ? 'Сервер отвечает, но база данных недоступна.'
              : 'Проверьте запуск backend и настройки адреса API.'
          }
        />
      ) : result.isSuccess ? (
        <p role="status">Подключение работает.</p>
      ) : null}
      <Button variant="secondary" loading={result.isFetching} onClick={() => void result.refetch()}>
        Повторить проверку
      </Button>
    </section>
  )
}

export function ApiPreviewPage() {
  return (
    <div className="container container--narrow ui-preview">
      <h1>Проверка подключения</h1>
      <p>Проверки обращаются к настоящему серверу независимо от тестовых данных витрины.</p>
      <HealthStatus check="live" title="Сервер" />
      <HealthStatus check="ready" title="База данных" />
    </div>
  )
}
