import { z } from 'zod'
import { ApiError } from '../../shared/api'

const positiveQuantity = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,8}$/, 'Введите целое количество больше нуля.')
const reason = z
  .string()
  .trim()
  .min(3, 'Укажите основание операции.')
  .max(500, 'Основание слишком длинное.')

export const receiveStockSchema = z.object({ quantity: positiveQuantity, comment: reason })
export const writeOffStockSchema = z.object({ quantity: positiveQuantity, reason })
export const adjustStockSchema = z.object({
  actual_on_hand: z
    .string()
    .trim()
    .regex(/^(?:0|[1-9]\d{0,8})$/, 'Введите целый фактический остаток.'),
  reason,
})

export type ReceiveStockValues = z.infer<typeof receiveStockSchema>
export type WriteOffStockValues = z.infer<typeof writeOffStockSchema>
export type AdjustStockValues = z.infer<typeof adjustStockSchema>

export function inventoryOperationError(error: unknown) {
  if (error instanceof ApiError && error.code === 'INSUFFICIENT_AVAILABLE_STOCK')
    return 'Нельзя списать зарезервированные единицы. Уменьшите количество.'
  if (error instanceof ApiError && error.code === 'ADJUSTMENT_BELOW_RESERVED')
    return 'Фактический остаток не может быть меньше зарезервированного.'
  if (error instanceof ApiError && error.code === 'NO_STOCK_CHANGE')
    return 'Укажите остаток, который отличается от текущего.'
  if (error instanceof ApiError && error.code === 'SKU_INACTIVE')
    return 'Операции для неактивной складской позиции недоступны.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение.'
  return 'Не удалось выполнить складскую операцию. Обновите данные и попробуйте ещё раз.'
}
