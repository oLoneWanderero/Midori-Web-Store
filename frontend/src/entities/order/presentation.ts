import type { OrderStatus } from './model'

export const orderStatusPresentation: Record<OrderStatus, { label: string; description: string }> = {
  NEW: { label: 'Принят', description: 'Магазин получил предварительный заказ.' },
  ASSEMBLING: { label: 'Собирается', description: 'Сотрудник магазина собирает ваш заказ.' },
  READY: { label: 'Готов к получению', description: 'Заказ собран и ожидает вас в магазине.' },
  COMPLETED: { label: 'Получен', description: 'Заказ выдан в магазине.' },
  CANCELLED: { label: 'Отменён', description: 'Заказ был отменён.' },
  EXPIRED: { label: 'Срок резерва истёк', description: 'Заказ не был получен в срок.' },
}

const currency = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2 })
const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'long', timeStyle: 'short' })

export const formatOrderMoney = (value: string) => currency.format(Number(value))
export const formatOrderDateTime = (value: string) => dateTime.format(new Date(value))
