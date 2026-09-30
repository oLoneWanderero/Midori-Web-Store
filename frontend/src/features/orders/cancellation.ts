import { ApiError } from '../../shared/api'

export type CancellationIssue = 'conflict' | 'not-found' | 'session-expired' | 'unavailable'

export function cancellationIssue(error: unknown): CancellationIssue {
  if (!(error instanceof ApiError)) return 'unavailable'
  if (
    error.status === 401 ||
    error.code === 'SESSION_EXPIRED' ||
    error.code === 'AUTH_SESSION_EXPIRED'
  )
    return 'session-expired'
  if (error.status === 404 || error.code === 'ORDER_NOT_FOUND') return 'not-found'
  if (error.status === 409) return 'conflict'
  return 'unavailable'
}

export function cancellationErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  return 'Не удалось отменить заказ. Попробуйте ещё раз.'
}
