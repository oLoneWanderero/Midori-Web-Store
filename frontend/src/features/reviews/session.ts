import type { QueryClient } from '@tanstack/react-query'
import { currentUserQueryKey, getCurrentUser } from '../../entities/user/model'
import type { CurrentUser } from '../../entities/user/model'
import type { ReviewActor } from '../../entities/review/model'
import { ApiError } from '../../shared/api/errors'
import { discardPrivateSessionData } from '../auth/session-cache'

export function isCurrentReviewActor(client: QueryClient, actor: ReviewActor) {
  const user = client.getQueryData<CurrentUser | null>(currentUserQueryKey)
  return user?.id === actor.id && user.role === actor.role
}

export async function requireReviewActor(client: QueryClient, actor: ReviewActor) {
  const matches = (user: CurrentUser | null | undefined) =>
    user?.id === actor.id && user.role === actor.role
  const changed = () =>
    new ApiError('REVIEW_SESSION_CHANGED', 'Аккаунт или права изменились. Обновите страницу.', 403)
  if (!matches(client.getQueryData<CurrentUser | null>(currentUserQueryKey))) throw changed()
  const current = await getCurrentUser()
  if (!matches(client.getQueryData<CurrentUser | null>(currentUserQueryKey))) throw changed()
  if (!matches(current)) {
    discardPrivateSessionData(client)
    client.setQueryData(currentUserQueryKey, current)
    throw changed()
  }
}
