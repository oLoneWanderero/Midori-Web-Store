import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'
import { accountOrdersQuery } from '../entities/order/account'
import {
  formatOrderDateTime,
  formatOrderMoney,
  orderStatusPresentation,
} from '../entities/order/presentation'
import { OrderSyncNotice } from '../features/orders/OrderSyncNotice'
import { ApiError } from '../shared/api'
import { Breadcrumbs, EmptyState, ErrorState, LoadingState } from '../shared/ui'
import './profile-orders.css'

const pageSize = 10

function readPage(value: string | null) {
  const page = Number(value ?? '1')
  return Number.isSafeInteger(page) && page > 0 ? page : 1
}

export function ProfileOrdersPage() {
  const [searchParams] = useSearchParams()
  const page = readPage(searchParams.get('page'))
  const orders = useQuery(accountOrdersQuery(page, pageSize))
  const accessError =
    orders.error instanceof ApiError && (orders.error.status === 401 || orders.error.status === 403)

  return (
    <div className="container profile-orders-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Профиль', to: '/profile' },
          { label: 'Заказы' },
        ]}
      />
      <header className="profile-orders-page__heading">
        <p className="eyebrow">АККАУНТ</p>
        <h1>История заказов</h1>
        <p>Состояние и состав предварительных заказов, оформленных в этом аккаунте.</p>
      </header>
      {orders.data && !accessError && (
        <OrderSyncNotice
          failed={orders.isRefetchError}
          fetching={orders.isFetching}
          onRetry={() => {
            void orders.refetch()
          }}
        />
      )}
      {orders.isPending ? (
        <LoadingState label="Загружаем заказы…" />
      ) : !orders.data || accessError ? (
        <ErrorState
          title="Не удалось загрузить заказы"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void orders.refetch()
          }}
          retrying={orders.isFetching}
        />
      ) : orders.data.total === 0 ? (
        <EmptyState
          title="Заказов пока нет"
          description="Оформленные после входа заказы появятся здесь."
          action={
            <Link className="ui-button ui-button--primary" to="/catalog">
              Перейти в каталог
            </Link>
          }
        />
      ) : (
        <>
          <section className="profile-order-list" aria-label="История заказов">
            {orders.data.items.map((order) => {
              const status = orderStatusPresentation[order.status]
              return (
                <article className="profile-order-row" key={order.id}>
                  <div className="profile-order-row__main">
                    <p className="eyebrow">ЗАКАЗ №{order.id}</p>
                    <h2>
                      <Link to={`/profile/orders/${order.id}`}>
                        {formatOrderDateTime(order.created_at)}
                      </Link>
                    </h2>
                    <p>
                      {order.total_quantity} шт. · {formatOrderMoney(order.total)}
                    </p>
                  </div>
                  <div
                    className={`profile-order-row__status profile-order-row__status--${order.status.toLowerCase()}`}
                  >
                    <span>Статус</span>
                    <strong>{status.label}</strong>
                  </div>
                  <Link className="profile-order-row__link" to={`/profile/orders/${order.id}`}>
                    Подробнее
                  </Link>
                </article>
              )
            })}
          </section>
          <nav className="profile-orders-pagination" aria-label="Страницы истории заказов">
            {page > 1 ? (
              <Link className="ui-button ui-button--secondary" to={`?page=${page - 1}`}>
                Предыдущая
              </Link>
            ) : (
              <span />
            )}
            <span>Страница {page}</span>
            {page * pageSize < orders.data.total ? (
              <Link className="ui-button ui-button--secondary" to={`?page=${page + 1}`}>
                Следующая
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </>
      )}
    </div>
  )
}
