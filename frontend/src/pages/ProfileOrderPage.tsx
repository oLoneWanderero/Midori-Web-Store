import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { accountOrderQuery, isAccountOrderId } from '../entities/order/account'
import type { AccountOrder } from '../entities/order/account'
import {
  formatOrderDateTime,
  formatOrderMoney,
  orderStatusPresentation,
} from '../entities/order/presentation'
import { OrderCancellation } from '../features/orders/OrderCancellation'
import { OrderSyncNotice } from '../features/orders/OrderSyncNotice'
import { ApiError } from '../shared/api'
import { Breadcrumbs, ErrorState, LoadingState } from '../shared/ui'
import './profile-orders.css'
import '../entities/order/order-line.css'

function NotFound() {
  return (
    <div className="container container--narrow message-page">
      <p className="eyebrow">ЗАКАЗ</p>
      <h1>Заказ не найден</h1>
      <p className="intro">Он не существует или недоступен этому аккаунту.</p>
      <Link className="action-link" to="/profile/orders">
        К истории заказов
      </Link>
    </div>
  )
}

function Details({
  order,
  refetching,
  refetchFailed,
  onRetry,
}: {
  order: AccountOrder
  refetching: boolean
  refetchFailed: boolean
  onRetry: () => void
}) {
  const status = orderStatusPresentation[order.status]
  return (
    <div className="container profile-order-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Профиль', to: '/profile' },
          { label: 'Заказы', to: '/profile/orders' },
          { label: `Заказ №${order.id}` },
        ]}
      />
      <OrderSyncNotice failed={refetchFailed} fetching={refetching} onRetry={onRetry} />
      <header className="profile-order-page__heading">
        <div>
          <p className="eyebrow">ВАШ ЗАКАЗ</p>
          <h1>Заказ №{order.id}</h1>
          <p>{status.description}</p>
          <OrderCancellation order={order} />
        </div>
        <div
          className={`profile-order-row__status profile-order-row__status--${order.status.toLowerCase()}`}
        >
          <span>Статус</span>
          <strong>{status.label}</strong>
        </div>
      </header>
      <div className="profile-order-detail">
        <section
          className="profile-order-card profile-order-items"
          aria-labelledby="profile-order-items-title"
        >
          <div className="profile-order-card__heading">
            <h2 id="profile-order-items-title">Состав заказа</h2>
            <span>{order.total_quantity} шт.</span>
          </div>
          <ul>
            {order.items.map((item, index) => (
              <li className="order-line" key={`${item.name}-${index}`}>
                <div>
                  <h3>{item.name}</h3>
                  <p>
                    {item.quantity} шт. × {formatOrderMoney(item.unit_price)}
                  </p>
                </div>
                <strong>{formatOrderMoney(item.line_total)}</strong>
              </li>
            ))}
          </ul>
          <div className="order-total-line profile-order-total">
            <span>Итого</span>
            <strong>{formatOrderMoney(order.total)}</strong>
          </div>
        </section>
        <div className="profile-order-detail__side">
          <section className="profile-order-card" aria-labelledby="profile-order-dates-title">
            <h2 id="profile-order-dates-title">Даты</h2>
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
            </dl>
          </section>
          <section className="profile-order-card" aria-labelledby="profile-order-contacts-title">
            <h2 id="profile-order-contacts-title">Контакты заказа</h2>
            <dl>
              <div>
                <dt>Получатель</dt>
                <dd>{order.customer_name}</dd>
              </div>
              <div>
                <dt>Телефон</dt>
                <dd>{order.phone}</dd>
              </div>
              <div>
                <dt>Электронная почта</dt>
                <dd>{order.email ?? 'Не указана'}</dd>
              </div>
              <div>
                <dt>Комментарий</dt>
                <dd>{order.comment ?? 'Без комментария'}</dd>
              </div>
            </dl>
          </section>
          <section className="profile-order-card" aria-labelledby="profile-order-receipt-title">
            <h2 id="profile-order-receipt-title">Получение и оплата</h2>
            <p>Самовывоз из магазина. Оплата при получении.</p>
            <Link to="/pickup">Как получить заказ</Link>
          </section>
        </div>
      </div>
    </div>
  )
}

export function ProfileOrderPage() {
  const { orderId = '' } = useParams()
  const valid = isAccountOrderId(orderId)
  const order = useQuery({ ...accountOrderQuery(orderId), enabled: valid })
  if (!valid || (order.error instanceof ApiError && order.error.status === 404)) return <NotFound />
  if (order.isPending)
    return (
      <div className="container profile-order-page">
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
