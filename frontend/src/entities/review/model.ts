import type { CurrentUser } from '../user/model'

export type ReviewRating = 1 | 2 | 3 | 4 | 5
export type PublicReview = {
  id: number
  rating: ReviewRating
  comment: string | null
  author_name: string
  created_at: string
  updated_at: string
}
export type OwnReview = PublicReview & {
  product_id: number
  version: number
  is_hidden: boolean
  hidden_reason: string | null
}
export type AdminReview = OwnReview & {
  author_id: number
  product_name: string
  product_slug: string
  hidden_at: string | null
  hidden_by: number | null
}
export type ReviewPage<T> = { items: T[]; total: number; page: number; page_size: number }
export type ReviewPagination = { page?: number; pageSize?: number }
export type AdminReviewFilters = ReviewPagination & { productId?: number; isHidden?: boolean }
export type ReviewCreateInput = { rating: ReviewRating; comment?: string | null }
export type ReviewUpdateInput = ReviewCreateInput & { version: number }
export type ReviewVersionInput = { version: number }
export type ReviewHideInput = ReviewVersionInput & { reason: string }
export type ReviewActor = Pick<CurrentUser, 'id' | 'role'>
