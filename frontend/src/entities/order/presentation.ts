import type { OrderStatus } from './model'

export const orderStatusPresentation: Record<OrderStatus, { label: string; description: string }> =
  {
    NEW: { label: 'Принят', description: 'Магазин получил предварительный заказ.' },
    ASSEMBLING: { label: 'Собирается', description: 'Сотрудник магазина собирает ваш заказ.' },
    READY: { label: 'Готов к получению', description: 'Заказ собран и ожидает вас в магазине.' },
    COMPLETED: { label: 'Получен', description: 'Заказ выдан в магазине.' },
    CANCELLED: { label: 'Отменён', description: 'Заказ был отменён.' },
    EXPIRED: { label: 'Срок резерва истёк', description: 'Заказ не был получен в срок.' },
  }

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()

function dateTimeFormatter(timeZone?: string) {
  const key = timeZone ?? 'local'
  const cached = dateTimeFormatters.get(key)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('ru-RU', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(timeZone ? { timeZone } : {}),
  })
  dateTimeFormatters.set(key, formatter)
  return formatter
}

export function formatOrderMoney(value: string) {
  const [rubles = '0', kopecks = '00'] = value.split('.')
  return currency
    .formatToParts(BigInt(rubles))
    .map((part) => (part.type === 'fraction' ? kopecks : part.value))
    .join('')
}
export const formatOrderDateTime = (value: string, timeZone?: string) =>
  dateTimeFormatter(timeZone).format(new Date(value))
