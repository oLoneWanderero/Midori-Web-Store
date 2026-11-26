import { api } from '../../shared/api'
import type {
  AdminReviewFilters,
  ReviewCreateInput,
  ReviewHideInput,
  ReviewPagination,
  ReviewUpdateInput,
  ReviewVersionInput,
} from './model'
import {
  invalidReviewResponse,
  parseAdminReview,
  parseOwnReview,
  parseOwnReviewEnvelope,
  parsePublicReview,
  parseReviewPage,
} from './parse'
import {
  invalidReviewInput,
  requireReviewId,
  reviewCreateBody,
  reviewHideReason,
  reviewPagination,
} from './validation'

export function createReviewApi(client: Pick<typeof api, 'request'> = api) {
  const productPath = (id: number) => `/products/${requireReviewId(id)}/reviews`
  const reviewPath = (id: number) => `/reviews/${requireReviewId(id)}`
  const adminPath = (id: number) => `/admin/reviews/${requireReviewId(id)}`

  async function listProductReviews(
    productId: number,
    pagination: ReviewPagination = {},
    signal?: AbortSignal,
  ) {
    const { page, pageSize } = reviewPagination(pagination)
    const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
    return parseReviewPage(
      await client.request(productPath(productId), { query, signal }),
      parsePublicReview,
      page,
      pageSize,
    )
  }

  async function getOwnReview(productId: number, signal?: AbortSignal) {
    const review = parseOwnReviewEnvelope(
      await client.request(`${productPath(productId)}/me`, { signal }),
    )
    if (review !== null && review.product_id !== productId) return invalidReviewResponse()
    return review
  }

  async function createReview(productId: number, input: ReviewCreateInput) {
    const review = parseOwnReview(
      await client.request(productPath(productId), {
        method: 'POST',
        body: reviewCreateBody(input),
      }),
    )
    if (review.product_id !== productId) return invalidReviewResponse()
    return review
  }

  async function updateReview(reviewId: number, input: ReviewUpdateInput) {
    const body = { ...reviewCreateBody(input), version: requireReviewId(input.version) }
    const review = parseOwnReview(
      await client.request(reviewPath(reviewId), { method: 'PUT', body }),
    )
    if (review.id !== reviewId) return invalidReviewResponse()
    return review
  }

  async function deleteReview(reviewId: number, version: number): Promise<void> {
    const query = new URLSearchParams({ version: String(requireReviewId(version)) })
    const response = await client.request(reviewPath(reviewId), { method: 'DELETE', query })
    if (response !== undefined) return invalidReviewResponse()
  }

  async function listAdminReviews(filters: AdminReviewFilters = {}, signal?: AbortSignal) {
    const { page, pageSize } = reviewPagination(filters)
    const query = new URLSearchParams({ page: String(page), page_size: String(pageSize) })
    if (filters.productId !== undefined)
      query.set('product_id', String(requireReviewId(filters.productId)))
    if (filters.isHidden !== undefined) {
      if (typeof filters.isHidden !== 'boolean') return invalidReviewInput()
      query.set('is_hidden', String(filters.isHidden))
    }
    const result = parseReviewPage(
      await client.request('/admin/reviews', { query, signal }),
      parseAdminReview,
      page,
      pageSize,
    )
    if (
      result.items.some(
        (item) =>
          (filters.productId !== undefined && item.product_id !== filters.productId) ||
          (filters.isHidden !== undefined && item.is_hidden !== filters.isHidden),
      )
    )
      return invalidReviewResponse()
    return result
  }

  async function getAdminReview(reviewId: number, signal?: AbortSignal) {
    const review = parseAdminReview(await client.request(adminPath(reviewId), { signal }))
    if (review.id !== reviewId) return invalidReviewResponse()
    return review
  }

  async function moderate(reviewId: number, input: ReviewVersionInput, reason?: string) {
    const action = reason === undefined ? 'restore' : 'hide'
    const body = {
      version: requireReviewId(input.version),
      ...(reason === undefined ? {} : { reason }),
    }
    const review = parseAdminReview(
      await client.request(`${adminPath(reviewId)}/${action}`, { method: 'POST', body }),
    )
    if (review.id !== reviewId || review.is_hidden !== (action === 'hide'))
      return invalidReviewResponse()
    return review
  }

  return {
    listProductReviews,
    getOwnReview,
    createReview,
    updateReview,
    deleteReview,
    listAdminReviews,
    getAdminReview,
    hideReview: async (id: number, input: ReviewHideInput) =>
      moderate(id, input, reviewHideReason(input.reason)),
    restoreReview: (id: number, input: ReviewVersionInput) => moderate(id, input),
  }
}

export const reviewApi = createReviewApi()
export type ReviewApi = ReturnType<typeof createReviewApi>
