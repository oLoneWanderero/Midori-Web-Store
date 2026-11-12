import { mutationOptions, queryOptions } from '@tanstack/react-query'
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

export const productReviewsKey = (productId: number) => ['reviews', 'product', productId] as const
export const privateReviewsKey = [...privateQueryKey, 'reviews'] as const
const actorKey = (actor: ReviewActor | null) =>
  [...privateReviewsKey, actor?.id ?? null, actor?.role ?? null] as const

function requireActor(actor: ReviewActor | null, admin = false) {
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
        queryFn: ({ signal }) => {
          requireActor(actor)
          return service.getOwnReview(productId, signal)
        },
      }),
    adminList: (actor: ReviewActor | null, filters: AdminReviewFilters = {}) => {
      const parameters = { ...filters, ...reviewPagination(filters) }
      return queryOptions({
        queryKey: [...actorKey(actor), 'admin', 'list', parameters] as const,
        enabled: actor?.role === 'ADMIN',
        queryFn: ({ signal }) => {
          requireActor(actor, true)
          return service.listAdminReviews(parameters, signal)
        },
      })
    },
    adminDetail: (reviewId: number, actor: ReviewActor | null) =>
      queryOptions({
        queryKey: [...actorKey(actor), 'admin', 'detail', reviewId] as const,
        enabled: actor?.role === 'ADMIN',
        queryFn: ({ signal }) => {
          requireActor(actor, true)
          return service.getAdminReview(reviewId, signal)
        },
      }),
  }
}

export const reviewQueries = createReviewQueries()

export function invalidateReviewQueries(client: QueryClient) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'reviews' ||
      (queryKey[0] === privateReviewsKey[0] && queryKey[1] === 'reviews'),
  })
}

export function reviewMutations(client: QueryClient, service: ReviewApi = reviewApi) {
  const onSuccess = () => invalidateReviewQueries(client)
  return {
    create: (productId: number) =>
      mutationOptions({
        mutationFn: (input: ReviewCreateInput) => service.createReview(productId, input),
        retry: false,
        onSuccess,
      }),
    update: (reviewId: number) =>
      mutationOptions({
        mutationFn: (input: ReviewUpdateInput) => service.updateReview(reviewId, input),
        retry: false,
        onSuccess,
      }),
    delete: (reviewId: number) =>
      mutationOptions({
        mutationFn: (version: number) => service.deleteReview(reviewId, version),
        retry: false,
        onSuccess,
      }),
    hide: (reviewId: number) =>
      mutationOptions({
        mutationFn: (input: ReviewHideInput) => service.hideReview(reviewId, input),
        retry: false,
        onSuccess,
      }),
    restore: (reviewId: number) =>
      mutationOptions({
        mutationFn: (input: ReviewVersionInput) => service.restoreReview(reviewId, input),
        retry: false,
        onSuccess,
      }),
  }
}
