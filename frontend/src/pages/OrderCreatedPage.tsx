import { Link, useLocation, useParams } from 'react-router'

function confirmedPublicId(value: unknown) {
  if (typeof value !== 'object' || value === null || !('confirmedOrder' in value)) return undefined
  const order = value.confirmedOrder
  if (typeof order !== 'object' || order === null || !('public_id' in order) || typeof order.public_id !== 'string') return undefined
  return order.public_id
}

export function OrderCreatedPage() {
  const { publicId } = useParams()
  const location = useLocation()
  const confirmedId = confirmedPublicId(location.state)
  const confirmed = Boolean(publicId && confirmedId === publicId)

  if (!confirmed) return <div className="container container--narrow message-page">
    <p className="eyebrow">ЗАКАЗ</p>
    <h1>Не удалось подтвердить заказ</h1>
    <p className="intro">Откройте страницу после подтверждённого оформления или вернитесь в корзину.</p>
    <Link className="action-link" to="/cart">Перейти в корзину</Link>
  </div>

  return <div className="container container--narrow message-page">
    <p className="eyebrow">ЗАКАЗ ПРИНЯТ</p>
    <h1>Заказ оформлен</h1>
    <p className="intro">Магазин получил предварительный заказ. Оплатите его при получении.</p>
    <p>Сохраните адрес этой страницы, чтобы вернуться к заказу.</p>
    <Link className="action-link" to="/catalog">Вернуться в каталог</Link>
  </div>
}
