import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import {
  formatOrderDateTime,
  formatOrderMoney,
  orderStatusPresentation,
} from '../entities/order/presentation'
import { isStaffOrderId, staffOrderQuery } from '../entities/order/staff'
import type { StaffOrder, StaffOrderHistoryEntry } from '../entities/order/staff'
import { OrderSyncNotice } from '../features/orders/OrderSyncNotice'
import { StaffOrderActions } from '../features/staff/StaffOrderActions'
import { ApiError } from '../shared/api'
import { Breadcrumbs, ErrorState, LoadingState } from '../shared/ui'
import './staff-order.css'
import '../entities/order/order-line.css'

const staffStatusDescription: Record<StaffOrder['status'], string> = {
  NEW: 'Заказ ожидает начала сборки.',
  ASSEMBLING: 'Заказ находится в сборке.',
  READY: 'Заказ собран и ожидает покупателя.',
  COMPLETED: 'Заказ выдан покупателю.',
  CANCELLED: 'Заказ отменён.',
  EXPIRED: 'Срок резерва заказа истёк.',
}

function NotFound() {
  return (
    <div className="container container--narrow message-page">
      <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
      <h1>Заказ не найден</h1>
      <p className="intro">Он не существует или недоступен для рабочего раздела.</p>
      <Link className="action-link" to="/staff">
        К списку заказов
      </Link>
    </div>
  )
}

function historyActor(entry: StaffOrderHistoryEntry) {
  if (entry.actor_type === 'SYSTEM') return 'Система'
  if (entry.actor_type === 'CUSTOMER') return `Покупатель: ${entry.actor_name}`
  return `Сотрудник: ${entry.actor_name}`
}

function Details({
  order,
  refetching,
  refetchFailed,
  onRetry,
}: {
  order: StaffOrder
  refetching: boolean
  refetchFailed: boolean
  onRetry: () => void
}) {
  const status = orderStatusPresentation[order.status]
  return (
    <div className="container staff-order-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Заказы магазина', to: '/staff' },
          { label: `Заказ №${order.id}` },
        ]}
      />
      <OrderSyncNotice failed={refetchFailed} fetching={refetching} onRetry={onRetry} />
      <header className="staff-order-page__heading">
        <div>
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>Заказ №{order.id}</h1>
          <p>{staffStatusDescription[order.status]}</p>
        </div>
        <div className={`staff-order-status staff-order-status--${order.status.toLowerCase()}`}>
          <span>Статус</span>
          <strong>{status.label}</strong>
        </div>
      </header>

      <div className="staff-order-layout">
        <div className="staff-order-layout__main">
          <section
            className="staff-order-card staff-order-items"
            aria-labelledby="staff-order-items-title"
          >
            <div className="staff-order-card__heading">
              <h2 id="staff-order-items-title">Состав заказа</h2>
              <span>{order.total_quantity} шт.</span>
            </div>
            <ul>
              {order.items.map((item) => (
                <li className="order-line" key={item.sku_id}>
                  <div>
                    <h3>{item.name}</h3>
                    <p>
                      Артикул {item.article} · SKU {item.sku_id}
                    </p>
                    <p>
                      {item.quantity} шт. × {formatOrderMoney(item.unit_price)}
                    </p>
                  </div>
                  <strong>{formatOrderMoney(item.line_total)}</strong>
                </li>
              ))}
            </ul>
            <div className="order-total-line staff-order-total">
              <span>Итого</span>
              <strong>{formatOrderMoney(order.total)}</strong>
            </div>
          </section>

          <section
            className="staff-order-card staff-order-history"
            aria-labelledby="staff-order-history-title"
          >
            <div className="staff-order-card__heading">
              <h2 id="staff-order-history-title">История заказа</h2>
              <span>{order.history.length}</span>
            </div>
            <ol>
              {order.history.map((entry, index) => {
                const entryStatus = orderStatusPresentation[entry.status]
                const current = index === order.history.length - 1
                return (
                  <li key={entry.id} aria-current={current ? 'step' : undefined}>
                    <span className="staff-order-history__marker" aria-hidden="true" />
                    <div>
                      <strong>{entryStatus.label}</strong>
                      <p>{historyActor(entry)}</p>
                    </div>
                    <time dateTime={entry.created_at}>{formatOrderDateTime(entry.created_at)}</time>
                  </li>
                )
              })}
            </ol>
          </section>
        </div>

        <aside className="staff-order-layout__side" aria-label="Сведения о заказе">
          <StaffOrderActions order={order} />
          <section className="staff-order-card" aria-labelledby="staff-order-contacts-title">
            <h2 id="staff-order-contacts-title">Покупатель</h2>
            <dl>
              <div>
                <dt>Имя</dt>
                <dd>{order.customer_name}</dd>
              </div>
              <div>
                <dt>Телефон</dt>
                <dd>
                  <a href={`tel:${order.phone.replace(/[^+\d]/g, '')}`}>{order.phone}</a>
                </dd>
              </div>
              <div>
                <dt>Электронная почта</dt>
                <dd>
                  {order.email ? <a href={`mailto:${order.email}`}>{order.email}</a> : 'Не указана'}
                </dd>
              </div>
              <div>
                <dt>Комментарий</dt>
                <dd>{order.comment ?? 'Без комментария'}</dd>
              </div>
            </dl>
          </section>

          <section className="staff-order-card" aria-labelledby="staff-order-reservation-title">
            <h2 id="staff-order-reservation-title">Заказ и резерв</h2>
            <dl>
              <div>
                <dt>Оформлен</dt>
                <dd>
                  <time dateTime={order.created_at}>{formatOrderDateTime(order.created_at)}</time>
                </dd>
              </div>
              <div>
                <dt>Резерв до</dt>
                <dd>
                  {order.reserved_until ? (
                    <time dateTime={order.reserved_until}>
                      {formatOrderDateTime(order.reserved_until)}
                    </time>
                  ) : (
                    'Не действует'
                  )}
                </dd>
              </div>
              <div>
                <dt>Код отслеживания</dt>
                <dd className="staff-order-code">{order.public_id}</dd>
              </div>
            </dl>
          </section>

          <section className="staff-order-card" aria-labelledby="staff-order-fulfillment-title">
            <h2 id="staff-order-fulfillment-title">Получение</h2>
            <p>Самовывоз из магазина. Оплата при получении.</p>
          </section>
        </aside>
      </div>
    </div>
  )
}

export function StaffOrderPage() {
  const { orderId = '' } = useParams()
  const valid = isStaffOrderId(orderId)
  const order = useQuery({ ...staffOrderQuery(orderId), enabled: valid })
  if (!valid || (order.error instanceof ApiError && order.error.status === 404)) return <NotFound />
  if (order.isPending)
    return (
      <div className="container staff-order-page">
        <LoadingState label="Загружаем заказ…" />
      </div>
    )
  if (
    !order.data ||
    (order.error instanceof ApiError && (order.error.status === 401 || order.error.status === 403))
  )
    return (
      <div className="container container--narrow message-page">
        <ErrorState
          title="Не удалось загрузить заказ"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void order.refetch()
          }}
          retrying={order.isFetching}
        />
      </div>
    )
  return (
    <Details
      order={order.data}
      refetching={order.isFetching}
      refetchFailed={order.isRefetchError}
      onRetry={() => {
        void order.refetch()
      }}
    />
  )
}
