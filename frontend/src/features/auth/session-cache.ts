import type { QueryClient } from '@tanstack/react-query'
import { cartQuery, cartQueryKey } from '../../entities/cart/model'
import type { Cart } from '../../entities/cart/model'
import { currentUserQueryKey } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { clearCheckoutAttemptStorage } from '../../shared/lib/checkout-attempt-storage'

export const signedOutTransitionKey = ['session-transition', 'signed-out'] as const

export async function cancelSessionQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.cancelQueries({ queryKey: privateQueryKey }),
    queryClient.cancelQueries({ queryKey: cartQueryKey }),
  ])
}

export function applyAuthenticatedSession(queryClient: QueryClient, user: CurrentUser, cart: Cart) {
  clearCheckoutAttemptStorage()
  queryClient.removeQueries({ queryKey: privateQueryKey })
  queryClient.setQueryData(currentUserQueryKey, user)
  queryClient.setQueryData(cartQueryKey, cart)
}

export function clearAuthenticatedSession(queryClient: QueryClient) {
  clearCheckoutAttemptStorage()
  queryClient.removeQueries({ queryKey: privateQueryKey })
  queryClient.setQueryData(currentUserQueryKey, null)
  queryClient.removeQueries({ queryKey: cartQueryKey })
}

export function markSignedOutTransition(queryClient: QueryClient) {
  queryClient.setQueryData(signedOutTransitionKey, true)
}

export function clearSignedOutTransition(queryClient: QueryClient) {
  queryClient.removeQueries({ queryKey: signedOutTransitionKey, exact: true })
}

export async function loadGuestCart(queryClient: QueryClient) {
  try {
    await queryClient.fetchQuery({ ...cartQuery, staleTime: 0 })
    return true
  } catch {
    return false
  }
}
