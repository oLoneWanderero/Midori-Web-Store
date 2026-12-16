import type { AdminReview, OwnReview } from '../entities/review/model'
import type { CurrentUser } from '../entities/user/model'

export const reviewCustomer: CurrentUser = {
  id: 1,
  name: 'Анна',
  email: 'customer@example.com',
  role: 'CUSTOMER',
}
export const reviewAdmin: CurrentUser = {
  id: 3,
  name: 'Мария',
  email: 'admin@example.com',
  role: 'ADMIN',
}
export const ownReviewFixture: OwnReview = {
  id: 41,
  product_id: 7,
  version: 1,
  rating: 4,
  comment: 'Мой отзыв.',
  author_name: 'Анна',
  created_at: '2026-11-12T04:00:00Z',
  updated_at: '2026-11-12T04:00:00Z',
  is_hidden: false,
  hidden_reason: null,
}
export const adminReviewFixture: AdminReview = {
  ...ownReviewFixture,
  author_id: 1,
  product_name: 'Чай',
  product_slug: '7',
  hidden_at: null,
  hidden_by: null,
}
