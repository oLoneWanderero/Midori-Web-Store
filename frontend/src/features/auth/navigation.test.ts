import { describe, expect, it } from 'vitest'
import { readLoginNavigationState } from './navigation'

describe('auth navigation state', () => {
  it('keeps a local protected path and a known reason', () => {
    expect(
      readLoginNavigationState({ returnTo: '/staff?status=ready#order', reason: 'expired' }),
    ).toEqual({ returnTo: '/staff?status=ready#order', reason: 'expired' })
  })

  it('keeps the internal signed-out state', () => {
    expect(
      readLoginNavigationState({
        returnTo: '/profile',
        reason: 'signed-out',
        guestCartUnavailable: true,
      }),
    ).toEqual({ returnTo: '/profile', reason: 'signed-out', guestCartUnavailable: true })
  })

  it('drops a guest-cart warning outside a confirmed sign-out state', () => {
    expect(
      readLoginNavigationState({
        returnTo: '/profile',
        reason: 'required',
        guestCartUnavailable: true,
      }),
    ).toEqual({ returnTo: '/profile', reason: 'required' })
  })

  it.each([
    'https://example.com',
    '//example.com',
    '/\\example.com',
    '/login',
    '/register',
    'staff',
  ])('rejects an unsafe return target: %s', (returnTo) => {
    expect(readLoginNavigationState({ returnTo, reason: 'required' })).toEqual({
      returnTo: '/profile',
      reason: 'required',
    })
  })

  it('drops unknown state fields and reasons', () => {
    expect(
      readLoginNavigationState({ returnTo: '/profile', reason: 'private', token: 'secret' }),
    ).toEqual({ returnTo: '/profile' })
  })
})
