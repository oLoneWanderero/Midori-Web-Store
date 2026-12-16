import { describe, expect, it } from 'vitest'
import { ApiError } from '../../shared/api'
import { cancellationErrorMessage, cancellationIssue } from './cancellation'

describe('order cancellation errors', () => {
  it('classifies access, ownership and status conflicts', () => {
    expect(cancellationIssue(new ApiError('SESSION_EXPIRED', 'private', 401))).toBe(
      'session-expired',
    )
    expect(cancellationIssue(new ApiError('ORDER_NOT_FOUND', 'private', 404))).toBe('not-found')
    expect(cancellationIssue(new ApiError('ORDER_STATE_CONFLICT', 'private', 409))).toBe('conflict')
  })

  it('does not expose arbitrary backend messages', () => {
    expect(
      cancellationErrorMessage(new ApiError('UNAVAILABLE', 'private database detail', 503)),
    ).toBe('Не удалось отменить заказ. Попробуйте ещё раз.')
    expect(
      cancellationErrorMessage(new ApiError('NETWORK_ERROR', 'private network detail')),
    ).not.toContain('private')
  })
})
