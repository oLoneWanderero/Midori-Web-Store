import type { QueryClient } from '@tanstack/react-query'
import { currentUserQuery, currentUserQueryKey, getCurrentUser } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import type { ReviewActor } from '../../entities/review/model'
import { ApiError } from '../../shared/api/errors'
import { discardPrivateSessionData } from '../auth/session-cache'
import {
  advanceSessionScope,
  getSessionScope,
  isCurrentSessionScope,
} from '../../shared/api/session-scope'
import type { SessionScope } from '../../shared/api/session-scope'

export const isReviewSessionFailure = (error: unknown) =>
  error instanceof ApiError &&
  (error.status === 401 || error.code === 'ACCOUNT_BLOCKED' || error.code === 'USER_BLOCKED')

const refreshes = new WeakMap<QueryClient, { scope: SessionScope; promise: Promise<void> }>()
export function synchronizeReviewSession(client: QueryClient, error: unknown, scope: SessionScope) {
  if (!isCurrentSessionScope(client, scope)) return Promise.resolve()
  const pending = refreshes.get(client)
  if (pending?.scope === scope) return pending.promise
  const refresh = async () => {
    let boundary = scope
    if (isReviewSessionFailure(error)) {
      discardPrivateSessionData(client)
      boundary = advanceSessionScope(client, true)
    }
    try {
      await client.fetchQuery({ ...currentUserQuery, staleTime: 0, retry: false })
    } catch {
      /* The current-user query keeps the failure for access messages. */
    } finally {
      if (getSessionScope(client) === boundary && boundary.changing) advanceSessionScope(client)
      if (refreshes.get(client)?.scope === scope) refreshes.delete(client)
    }
  }
  const promise = refresh()
  refreshes.set(client, { scope, promise })
  return promise
}

export function isCurrentReviewActor(
  client: QueryClient,
  actor: ReviewActor,
  scope?: SessionScope,
) {
  const state = client.getQueryState<CurrentUser | null>(currentUserQueryKey)
  return (
    (!scope || isCurrentSessionScope(client, scope)) &&
    !state?.error &&
    state?.data?.id === actor.id &&
    state.data.role === actor.role
  )
}

export async function requireReviewActor(
  client: QueryClient,
  actor: ReviewActor,
  scope = getSessionScope(client),
) {
  const matches = (user: CurrentUser | null | undefined) =>
    user?.id === actor.id && user.role === actor.role
  const changed = () =>
    new ApiError('REVIEW_SESSION_CHANGED', 'Аккаунт или права изменились. Обновите страницу.', 403)
  if (!isCurrentReviewActor(client, actor, scope)) throw changed()
  let current: CurrentUser | null
  try {
    current = await getCurrentUser()
  } catch (error) {
    if (isCurrentSessionScope(client, scope) && isReviewSessionFailure(error))
      await synchronizeReviewSession(client, error, scope)
    throw error
  }
  if (!isCurrentReviewActor(client, actor, scope)) throw changed()
  if (!matches(current)) {
    advanceSessionScope(client, true)
    client.setQueryData(currentUserQueryKey, current)
    discardPrivateSessionData(client)
    throw changed()
  }
}
