import { Button } from '../../shared/ui'
import './order-sync.css'

type OrderSyncNoticeProps = {
  failed: boolean
  fetching: boolean
  onRetry: () => void
}

export function OrderSyncNotice({ failed, fetching, onRetry }: OrderSyncNoticeProps) {
  if (failed) {
    return (
      <div className="order-sync-notice order-sync-notice--error" role="alert">
        <span>Не удалось обновить данные. Показаны последние загруженные сведения.</span>
        <Button variant="secondary" loading={fetching} onClick={onRetry}>
          Повторить
        </Button>
      </div>
    )
  }
  if (fetching)
    return (
      <p className="order-sync-notice" role="status">
        Обновляем данные заказа…
      </p>
    )
  return null
}
