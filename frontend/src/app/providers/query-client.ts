import { QueryCache, QueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/errors'
import { currentUserQueryKey } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import { discardPrivateSessionData } from '../../features/auth/session-cache'

export function createQueryClient() {
  const isCurrentUser = (key: readonly unknown[]) =>
    key.length === currentUserQueryKey.length &&
    key.every((value, index) => value === currentUserQueryKey[index])
  const sessionFailure = (error: unknown) =>
    error instanceof ApiError &&
    (error.status === 401 || error.code === 'ACCOUNT_BLOCKED' || error.code === 'USER_BLOCKED')
  const cache = new QueryCache({
    onError: (error, query) => {
      if (isCurrentUser(query.queryKey)) {
        if (sessionFailure(error)) discardPrivateSessionData(client)
      } else if (
        (query.queryKey[0] === 'private' || query.queryKey[0] === 'cart') &&
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        const identity = client.getQueryState(currentUserQueryKey)
        if (identity?.data && !identity.error)
          void client.invalidateQueries({ queryKey: currentUserQueryKey, exact: true })
      }
    },
  })
  const client = new QueryClient({
    queryCache: cache,
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) =>
          failureCount < 1 &&
          error instanceof ApiError &&
          (error.code === 'NETWORK_ERROR' || (error.status !== undefined && error.status >= 500)),
      },
      mutations: { retry: false },
    },
  })
  let identity: string | null | undefined
  cache.subscribe((event) => {
    if (
      event.type !== 'updated' ||
      event.action.type !== 'success' ||
      !isCurrentUser(event.query.queryKey)
    )
      return
    const user = event.query.state.data as CurrentUser | null
    const next = user ? `${user.id}:${user.role}` : null
    const previous = identity
    identity = next
    // Explicit login/logout already replace the cache and cart atomically.
    if (previous !== undefined && previous !== next && !event.action.manual)
      discardPrivateSessionData(client)
  })
  return client
}
