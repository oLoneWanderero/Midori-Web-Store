import { CancelledError, mutationOptions, queryOptions } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { ApiError } from '../../shared/api/errors'
import { privateQueryKey } from '../../shared/api/query-scopes'
import { reviewApi } from './api'
import type { ReviewApi } from './api'
import type {
  AdminReviewFilters,
  ReviewActor,
  ReviewCreateInput,
  ReviewHideInput,
  ReviewPagination,
  ReviewUpdateInput,
  ReviewVersionInput,
} from './model'
import { reviewPagination } from './validation'
import { getSessionScope, isCurrentSessionScope } from '../../shared/api/session-scope'
import { currentUserQueryKey } from '../user/model'
import { hasUnknownReviewResult } from './write-result'

async function privateRead<T>(client: QueryClient, actor: ReviewActor, read: () => Promise<T>) {
  const scope = getSessionScope(client)
  const current = () => {
    const identity = client.getQueryState<ReviewActor | null>(currentUserQueryKey)
    return (
      isCurrentSessionScope(client, scope) &&
      !identity?.error &&
      (identity?.data === undefined ||
        (identity.data?.id === actor.id && identity.data.role === actor.role))
    )
  }
  if (!current()) throw new CancelledError({ silent: true })
  try {
    const value = await read()
    if (!current()) throw new CancelledError({ silent: true })
    return value
  } catch (error) {
    if (!current()) throw new CancelledError({ silent: true })
    throw error
  }
}

export const productReviewsKey = (productId: number) => ['reviews', 'product', productId] as const
export const privateReviewsKey = [...privateQueryKey, 'reviews'] as const
const actorKey = (actor: ReviewActor | null) =>
  [...privateReviewsKey, actor?.id ?? null, actor?.role ?? null] as const

function requireActor(actor: ReviewActor | null, admin = false): asserts actor is ReviewActor {
  if (!actor) throw new ApiError('AUTH_REQUIRED', 'Требуется вход.', 401)
  if (admin && actor.role !== 'ADMIN') throw new ApiError('FORBIDDEN', 'Недостаточно прав.', 403)
}

export function createReviewQueries(service: ReviewApi = reviewApi) {
  return {
    product: (productId: number, pagination: ReviewPagination = {}) => {
      const page = reviewPagination(pagination)
      return queryOptions({
        queryKey: [...productReviewsKey(productId), page] as const,
        queryFn: ({ signal }) => service.listProductReviews(productId, page, signal),
      })
    },
    own: (productId: number, actor: ReviewActor | null) =>
      queryOptions({
        queryKey: [...actorKey(actor), 'own', productId] as const,
        enabled: actor !== null,
        queryFn: ({ signal, client }) => {
          requireActor(actor)
          return privateRead(client, actor, () => service.getOwnReview(productId, signal))
        },
      }),
    adminList: (actor: ReviewActor | null, filters: AdminReviewFilters = {}) => {
      const parameters = { ...filters, ...reviewPagination(filters) }
      return queryOptions({
        queryKey: [...actorKey(actor), 'admin', 'list', parameters] as const,
        enabled: actor?.role === 'ADMIN',
        queryFn: ({ signal, client }) => {
          requireActor(actor, true)
          return privateRead(client, actor, () => service.listAdminReviews(parameters, signal))
        },
      })
    },
    adminDetail: (reviewId: number, actor: ReviewActor | null) =>
      queryOptions({
        queryKey: [...actorKey(actor), 'admin', 'detail', reviewId] as const,
        enabled: actor?.role === 'ADMIN',
        queryFn: ({ signal, client }) => {
          requireActor(actor, true)
          return privateRead(client, actor, () => service.getAdminReview(reviewId, signal))
        },
      }),
  }
}

export const reviewQueries = createReviewQueries()

export async function invalidateProductRatingQueries(client: QueryClient) {
  const predicate = ({ queryKey }: { queryKey: readonly unknown[] }) =>
    (queryKey[0] === 'catalog' && queryKey[1] === 'products') ||
    (queryKey[0] === 'products' && queryKey[1] === 'detail')
  await client.cancelQueries({ predicate })
  await client.invalidateQueries({ predicate, refetchType: 'all' })
}

export function invalidatePublicReviewQueries(client: QueryClient, productId?: number) {
  return Promise.all([
    client.invalidateQueries({
      queryKey: productId === undefined ? ['reviews'] : productReviewsKey(productId),
    }),
    invalidateProductRatingQueries(client),
  ])
}

export function invalidateReviewQueries(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === 'reviews' ||
        (queryKey[0] === privateReviewsKey[0] && queryKey[1] === 'reviews'),
    }),
    invalidateProductRatingQueries(client),
  ])
}

export function reviewMutations(client: QueryClient, service: ReviewApi = reviewApi) {
  const onSuccess = () => invalidateReviewQueries(client)
  const onError = (error: unknown) => {
    if (
      hasUnknownReviewResult(error) ||
      (error instanceof ApiError && (error.status === 409 || error.status === 404))
    )
      return invalidatePublicReviewQueries(client)
  }
  const mutationKey = [...privateReviewsKey, 'command']
  return {
    create: (productId: number) =>
      mutationOptions({
        mutationKey,
        mutationFn: (input: ReviewCreateInput) => service.createReview(productId, input),
        retry: false,
        onSuccess,
        onError,
      }),
    update: (reviewId: number) =>
      mutationOptions({
        mutationKey,
        mutationFn: (input: ReviewUpdateInput) => service.updateReview(reviewId, input),
        retry: false,
        onSuccess,
        onError,
      }),
    delete: (reviewId: number) =>
      mutationOptions({
        mutationKey,
        mutationFn: (version: number) => service.deleteReview(reviewId, version),
        retry: false,
        onSuccess,
        onError,
      }),
    hide: (reviewId: number) =>
      mutationOptions({
        mutationKey,
        mutationFn: (input: ReviewHideInput) => service.hideReview(reviewId, input),
        retry: false,
        onSuccess,
        onError,
      }),
    restore: (reviewId: number) =>
      mutationOptions({
        mutationKey,
        mutationFn: (input: ReviewVersionInput) => service.restoreReview(reviewId, input),
        retry: false,
        onSuccess,
        onError,
      }),
  }
}
