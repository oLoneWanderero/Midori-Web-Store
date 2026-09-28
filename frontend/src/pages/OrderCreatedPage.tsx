import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { isPublicOrderId, publicOrderQuery } from '../entities/order/model'
import type { OrderStatus, PublicOrder } from '../entities/order/model'
import { ApiError } from '../shared/api'
import { Breadcrumbs, ErrorState, LoadingState } from '../shared/ui'
import './order.css'

const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 })
const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' })

const statusPresentation: Record<OrderStatus, { label: string; description: string }> = {
  NEW: { label: 'Принят', description: 'Магазин получил предварительный заказ.' },
  ASSEMBLING: { label: 'Собирается', description: 'Сотрудник магазина собирает ваш заказ.' },
  READY: { label: 'Готов к получению', description: 'Заказ собран и ожидает вас в магазине.' },
  COMPLETED: { label: 'Получен', description: 'Заказ выдан в магазине.' },
  CANCELLED: { label: 'Отменён', description: 'Заказ был отменён.' },
  EXPIRED: { label: 'Срок резерва истёк', description: 'Заказ не был получен в срок.' },
}

function formatMoney(value: string) {
  return currency.format(Number(value))
}

function OrderNotFound() {
  return <div className="container container--narrow message-page">
    <p className="eyebrow">ЗАКАЗ</p>
    <h1>Заказ не найден</h1>
    <p className="intro">Проверьте адрес страницы. Для безопасности сведения по неизвестному заказу не отображаются.</p>
    <Link className="action-link" to="/catalog">Перейти в каталог</Link>
  </div>
}

function OrderDetails({ order }: { order: PublicOrder }) {
  const status = statusPresentation[order.status]
  return <div className="container order-page">
    <Breadcrumbs items={[{ label: 'Главная', to: '/' }, { label: 'Заказ' }]} />
    <header className="order-heading">
      <div>
        <p className="eyebrow">ПРЕДВАРИТЕЛЬНЫЙ ЗАКАЗ</p>
        <h1>Заказ {order.public_id.slice(0, 8).toUpperCase()}</h1>
        <p>{status.description}</p>
      </div>
      <div className={`order-status order-status--${order.status.toLowerCase()}`}><span>Статус</span><strong>{status.label}</strong></div>
    </header>

    <div className="order-layout">
      <section className="order-card order-items" aria-labelledby="order-items-title">
        <div className="order-card__heading"><h2 id="order-items-title">Состав заказа</h2><span>{order.total_quantity} шт.</span></div>
        <ul>
          {order.items.map((item, index) => <li key={`${item.name}-${index}`}>
            <div><h3>{item.name}</h3><p>{item.quantity} шт. × {formatMoney(item.unit_price)}</p></div>
            <strong>{formatMoney(item.line_total)}</strong>
          </li>)}
        </ul>
        <div className="order-total"><span>Итого</span><strong>{formatMoney(order.total)}</strong></div>
      </section>

      <aside className="order-sidebar" aria-label="Информация о заказе">
        <section className="order-card" aria-labelledby="order-dates-title">
          <h2 id="order-dates-title">Даты</h2>
          <dl className="order-facts">
            <div><dt>Оформлен</dt><dd><time dateTime={order.created_at}>{dateTime.format(new Date(order.created_at))}</time></dd></div>
            <div><dt>Резерв до</dt><dd>{order.reserved_until ? <time dateTime={order.reserved_until}>{dateTime.format(new Date(order.reserved_until))}</time> : 'Не действует'}</dd></div>
          </dl>
        </section>
        <section className="order-card" aria-labelledby="order-pickup-title">
          <h2 id="order-pickup-title">Получение и оплата</h2>
          <p>Самовывоз из магазина. Оплата производится при получении.</p>
          <Link to="/pickup">Как получить заказ</Link>
        </section>
      </aside>
    </div>
    <p className="order-public-id">Номер заказа: <code>{order.public_id}</code></p>
  </div>
}

export function OrderCreatedPage() {
  const { publicId = '' } = useParams()
  const validPublicId = isPublicOrderId(publicId)
  const order = useQuery({ ...publicOrderQuery(publicId), enabled: validPublicId })

  if (!validPublicId || (order.error instanceof ApiError && order.error.status === 404)) return <OrderNotFound />
  if (order.isPending) return <div className="container order-page order-page--state"><LoadingState label="Загружаем заказ…" /></div>
  if (order.isError) return <div className="container container--narrow message-page"><ErrorState title="Не удалось загрузить заказ" description="Проверьте соединение и попробуйте ещё раз." onRetry={() => { void order.refetch() }} retrying={order.isFetching} /></div>
  return <OrderDetails order={order.data} />
}
