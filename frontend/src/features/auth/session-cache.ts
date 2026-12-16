import type { QueryClient } from '@tanstack/react-query'
import { cartQuery, cartQueryKey } from '../../entities/cart/model'
import type { Cart } from '../../entities/cart/model'
import { currentUserQueryKey } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { beginCartContextChange, finishCartContextChange } from '../../shared/api/cart-context'
import { clearCheckoutAttemptStorage } from '../../shared/lib/checkout-attempt-storage'
import { advanceSessionScope } from '../../shared/api/session-scope'

export const signedOutTransitionKey = ['session-transition', 'signed-out'] as const

function discardPrivateMutations(queryClient: QueryClient) {
  const cache = queryClient.getMutationCache()
  cache.getAll().forEach((mutation) => {
    if (mutation.options.mutationKey?.[0] === privateQueryKey[0]) cache.remove(mutation)
  })
}

export function discardPrivateSessionData(queryClient: QueryClient) {
  advanceSessionScope(queryClient, true)
  discardPrivateMutations(queryClient)
  beginCartContextChange(queryClient)
  const privateData = (query: { queryKey: readonly unknown[] }) =>
    query.queryKey[0] === privateQueryKey[0] &&
    !(query.queryKey[1] === 'auth' && query.queryKey[2] === 'me')
  void queryClient.cancelQueries({ predicate: privateData })
  void queryClient.cancelQueries({ queryKey: cartQueryKey })
  queryClient.removeQueries({ predicate: privateData })
  queryClient.removeQueries({ queryKey: cartQueryKey })
  clearCheckoutAttemptStorage()
  finishCartContextChange(queryClient)
  advanceSessionScope(queryClient)
}

export async function cancelSessionQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.cancelQueries({ queryKey: privateQueryKey }),
    queryClient.cancelQueries({ queryKey: cartQueryKey }),
  ])
}

export async function beginSessionTransition(queryClient: QueryClient) {
  advanceSessionScope(queryClient, true)
  discardPrivateMutations(queryClient)
  beginCartContextChange(queryClient)
  await cancelSessionQueries(queryClient)
}

export function resumeSessionQueries(queryClient: QueryClient) {
  advanceSessionScope(queryClient)
  finishCartContextChange(queryClient)
  void queryClient.invalidateQueries({ queryKey: cartQueryKey })
}

export function applyAuthenticatedSession(queryClient: QueryClient, user: CurrentUser, cart: Cart) {
  advanceSessionScope(queryClient, true)
  discardPrivateMutations(queryClient)
  finishCartContextChange(queryClient)
  clearCheckoutAttemptStorage()
  queryClient.removeQueries({ queryKey: privateQueryKey })
  queryClient.setQueryData(currentUserQueryKey, user)
  queryClient.setQueryData(cartQueryKey, cart)
  advanceSessionScope(queryClient)
}

export function clearAuthenticatedSession(queryClient: QueryClient) {
  advanceSessionScope(queryClient, true)
  discardPrivateMutations(queryClient)
  finishCartContextChange(queryClient)
  clearCheckoutAttemptStorage()
  queryClient.removeQueries({ queryKey: privateQueryKey })
  queryClient.setQueryData(currentUserQueryKey, null)
  queryClient.removeQueries({ queryKey: cartQueryKey })
  advanceSessionScope(queryClient)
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
