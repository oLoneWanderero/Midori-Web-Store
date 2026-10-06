import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'
import { orderStatuses } from '../entities/order/model'
import {
  formatOrderDateTime,
  formatOrderMoney,
  orderStatusPresentation,
} from '../entities/order/presentation'
import { staffOrdersQuery } from '../entities/order/staff'
import { OrderSyncNotice } from '../features/orders/OrderSyncNotice'
import {
  readStaffOrdersPage,
  readStaffOrderStatus,
  staffOrdersSearch,
} from '../features/staff/order-list-params'
import { ApiError } from '../shared/api'
import { Breadcrumbs, EmptyState, ErrorState, LoadingState, Select } from '../shared/ui'
import './staff-orders.css'

const pageSize = 10

export function StaffOrdersPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const page = readStaffOrdersPage(searchParams.get('page'))
  const statusFilter = readStaffOrderStatus(searchParams.get('status'))
  const orders = useQuery(staffOrdersQuery(page, statusFilter, pageSize))
  const accessError =
    orders.error instanceof ApiError && (orders.error.status === 401 || orders.error.status === 403)
  const pageOutOfRange = Boolean(
    orders.data && orders.data.total > 0 && orders.data.items.length === 0 && page > 1,
  )

  useEffect(() => {
    if (pageOutOfRange)
      setSearchParams(staffOrdersSearch(1, statusFilter).replace(/^\?/, ''), { replace: true })
  }, [pageOutOfRange, setSearchParams, statusFilter])

  const changeStatus = (value: string) => {
    const nextStatus = readStaffOrderStatus(value)
    setSearchParams(staffOrdersSearch(1, nextStatus).replace(/^\?/, ''))
  }

  return (
    <div className="container staff-orders-page">
      <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Заказы магазина' }]} />
      <div className="staff-orders-page__topline">
        <header className="staff-orders-page__heading">
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>Заказы магазина</h1>
          <p>Очередь предварительных заказов для сборки и выдачи.</p>
        </header>
        <div className="staff-orders-tools">
          <div className="staff-orders-tools__links">
            <Link className="ui-button ui-button--secondary" to="/staff/products">
              Ассортимент
            </Link>
            <Link className="ui-button ui-button--secondary" to="/staff/brands">
              Бренды
            </Link>
            <Link className="ui-button ui-button--secondary" to="/staff/inventory">
              Склад
            </Link>
          </div>
          <div className="staff-orders-filter">
            <Select
              label="Статус заказа"
              value={statusFilter?.toLowerCase() ?? ''}
              onChange={(event) => changeStatus(event.target.value)}
            >
              <option value="">Все статусы</option>
              {orderStatuses.map((status) => (
                <option key={status} value={status.toLowerCase()}>
                  {orderStatusPresentation[status].label}
                </option>
              ))}
            </Select>
          </div>
        </div>
      </div>

      {orders.data && !accessError && (
        <OrderSyncNotice
          failed={orders.isRefetchError}
          fetching={orders.isFetching}
          onRetry={() => {
            void orders.refetch()
          }}
        />
      )}
      {orders.isPending || pageOutOfRange ? (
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
          title={statusFilter ? 'Нет заказов с таким статусом' : 'Заказов пока нет'}
          description={
            statusFilter
              ? 'Выберите другой статус или вернитесь ко всем заказам.'
              : 'Новые предварительные заказы появятся здесь.'
          }
          action={
            statusFilter ? (
              <button
                className="ui-button ui-button--secondary"
                type="button"
                onClick={() => changeStatus('')}
              >
                Показать все заказы
              </button>
            ) : undefined
          }
        />
      ) : (
        <>
          <section className="staff-order-list" aria-label="Заказы магазина">
            {orders.data.items.map((order) => {
              const status = orderStatusPresentation[order.status]
              return (
                <article className="staff-order-row" key={order.id}>
                  <div className="staff-order-row__identity">
                    <p className="eyebrow">ЗАКАЗ №{order.id}</p>
                    <h2>
                      <Link to={`/staff/orders/${order.id}`}>
                        {formatOrderDateTime(order.created_at)}
                      </Link>
                    </h2>
                  </div>
                  <dl className="staff-order-row__facts">
                    <div>
                      <dt>Товаров</dt>
                      <dd>{order.total_quantity} шт.</dd>
                    </div>
                    <div>
                      <dt>Сумма</dt>
                      <dd>{formatOrderMoney(order.total)}</dd>
                    </div>
                    <div>
                      <dt>Резерв до</dt>
                      <dd>
                        {order.reserved_until
                          ? formatOrderDateTime(order.reserved_until)
                          : 'Не действует'}
                      </dd>
                    </div>
                  </dl>
                  <div
                    className={`staff-order-row__status staff-order-row__status--${order.status.toLowerCase()}`}
                  >
                    <span>Статус</span>
                    <strong>{status.label}</strong>
                  </div>
                  <Link className="staff-order-row__link" to={`/staff/orders/${order.id}`}>
                    Подробнее
                  </Link>
                </article>
              )
            })}
          </section>
          <nav className="staff-orders-pagination" aria-label="Страницы заказов магазина">
            {page > 1 ? (
              <Link
                className="ui-button ui-button--secondary"
                to={staffOrdersSearch(page - 1, statusFilter)}
              >
                Предыдущая
              </Link>
            ) : (
              <span />
            )}
            <span>Страница {page}</span>
            {page * pageSize < orders.data.total ? (
              <Link
                className="ui-button ui-button--secondary"
                to={staffOrdersSearch(page + 1, statusFilter)}
              >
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
