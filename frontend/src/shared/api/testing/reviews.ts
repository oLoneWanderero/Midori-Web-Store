import type { AdminReview, OwnReview, PublicReview } from '../../../entities/review/model'
import { parseAdminReview } from '../../../entities/review/parse'
import {
  isReviewId,
  invalidReviewInput,
  reviewCreateBody,
  reviewHideReason,
  requireReviewId,
} from '../../../entities/review/validation'
import { ApiError } from '../errors'
import type { ProductRating } from '../../../entities/product/rating'

type Actor = { id: number; name: string; role: 'CUSTOMER' | 'STAFF' | 'ADMIN' }
type Product = { id: number; name: string; slug: string; visible: boolean }
type Options = {
  product: (id: number) => Product | undefined
  storage?: Pick<Storage, 'getItem' | 'setItem'> | undefined
  empty: boolean
}
const storageKey = 'midori:fixture-reviews:v1'
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const error = (code: string, message: string, status: number) =>
  Response.json({ error: { code, message } }, { status })
const validation = () => error('VALIDATION_ERROR', 'Проверьте параметры отзыва.', 422)
const reviewMissing = () => error('REVIEW_NOT_FOUND', 'Отзыв не найден.', 404)
const productMissing = () => error('PRODUCT_NOT_FOUND', 'Товар не найден.', 404)
const conflict = () => error('REVIEW_VERSION_CONFLICT', 'Отзыв уже изменен.', 409)

export const isReviewEndpoint = (pathname: string) =>
  /\/(?:products\/[^/]+\/reviews(?:\/me)?|reviews\/[^/]+|admin\/reviews(?:\/[^/]+(?:\/(?:hide|restore))?)?)$/.test(
    pathname,
  )

function publicReview(review: AdminReview): PublicReview {
  const { id, rating, comment, author_name, created_at, updated_at } = review
  return { id, rating, comment, author_name, created_at, updated_at }
}
function ownReview(review: AdminReview): OwnReview {
  const { product_id, version, is_hidden, hidden_reason } = review
  return { ...publicReview(review), product_id, version, is_hidden, hidden_reason }
}

export function createReviewFixture({ product, storage, empty }: Options) {
  const seedProduct = product(1)
  let reviews: AdminReview[] =
    empty || !seedProduct
      ? []
      : Array.from({ length: 12 }, (_, index) => ({
          id: index + 1,
          product_id: 1,
          product_name: seedProduct.name,
          product_slug: seedProduct.slug,
          author_id: 20 + index,
          author_name: `Покупатель ${index + 1}`,
          rating: 5,
          comment: index % 2 ? null : 'Приятный вкус.',
          version: 1,
          is_hidden: false,
          hidden_reason: null,
          hidden_at: null,
          hidden_by: null,
          created_at: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
          updated_at: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
        }))
  const secondProduct = product(2)
  if (!empty && secondProduct)
    reviews.push({
      id: 13,
      product_id: 2,
      product_name: secondProduct.name,
      product_slug: secondProduct.slug,
      author_id: 1,
      author_name: 'Анна Соколова',
      rating: 3,
      comment: 'Мой отзыв.',
      version: 2,
      is_hidden: true,
      hidden_reason: 'Нарушение правил публикации.',
      hidden_at: '2026-11-02T00:00:00Z',
      hidden_by: 3,
      created_at: '2026-11-01T00:00:00Z',
      updated_at: '2026-11-02T00:00:00Z',
    })
  let nextId = 14
  try {
    const raw: unknown = JSON.parse(storage?.getItem(storageKey) ?? 'null')
    if (record(raw) && Array.isArray(raw.items) && isReviewId(raw.nextId)) {
      const stored = raw.items.map(parseAdminReview)
      if (
        stored.every((item) => item.id < Number(raw.nextId)) &&
        new Set(stored.map((item) => `${item.product_id}:${item.author_id}`)).size ===
          stored.length &&
        new Set(stored.map((item) => item.id)).size === stored.length
      ) {
        reviews = stored
        nextId = raw.nextId
      }
    }
  } catch {
    /* Invalid or unavailable test storage falls back to the seed. */
  }

  const persist = () => {
    try {
      storage?.setItem(storageKey, JSON.stringify({ nextId, items: reviews }))
    } catch {
      /* The in-memory scenario remains usable without sessionStorage. */
    }
  }
  const currentRows = (actor?: Actor) =>
    reviews
      .filter((item) => product(item.product_id))
      .map((item) => {
        const currentProduct = product(item.product_id)!
        return {
          ...item,
          product_name: currentProduct.name,
          product_slug: currentProduct.slug,
          author_name: item.author_id === actor?.id ? actor.name : item.author_name,
        }
      })

  function handle(
    url: URL,
    init: RequestInit | undefined,
    actor: Actor | undefined,
    csrf: boolean,
    unavailable: boolean,
  ): Response {
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const productMatch = path.match(/\/products\/([^/]+)\/reviews(\/me)?$/)
    const adminMatch = path.match(/\/admin\/reviews(?:\/([^/]+)(?:\/(hide|restore))?)?$/)
    const ownMatch = adminMatch || productMatch ? null : path.match(/\/reviews\/([^/]+)$/)
    const publicRead = !!productMatch && !productMatch[2] && method === 'GET'
    if (!publicRead && !actor) return error('AUTH_REQUIRED', 'Требуется вход.', 401)
    if (adminMatch && actor?.role !== 'ADMIN') return error('FORBIDDEN', 'Недостаточно прав.', 403)
    if (method !== 'GET' && !csrf)
      return error('CSRF_INVALID', 'Защитная сессия недействительна.', 403)
    if (unavailable) return error('UNAVAILABLE', 'Отзывы временно недоступны.', 503)
    const allowedQuery =
      adminMatch && !adminMatch[1]
        ? ['page', 'page_size', 'product_id', 'is_hidden']
        : publicRead
          ? ['page', 'page_size']
          : method === 'DELETE'
            ? ['version']
            : []
    if (
      [...url.searchParams.keys()].some(
        (key) => !allowedQuery.includes(key) || url.searchParams.getAll(key).length > 1,
      )
    )
      return validation()
    const parameter = (value: string | null) => {
      if (value === null || !/^\d+$/.test(value)) return invalidReviewInput()
      return requireReviewId(Number(value))
    }
    try {
      const productId = productMatch ? parameter(productMatch[1]!) : undefined
      const reviewId = adminMatch?.[1] || ownMatch?.[1]
      const id = reviewId ? parameter(reviewId) : undefined
      const rows = currentRows(actor)
      const existing = rows.find((item) =>
        id !== undefined
          ? item.id === id
          : item.product_id === productId && item.author_id === actor?.id,
      )
      const currentProduct = productId === undefined ? undefined : product(productId)

      if (method === 'GET' && ((productMatch && !productMatch[2]) || (adminMatch && !id))) {
        if (productMatch && !currentProduct?.visible) return productMissing()
        const page = parameter(url.searchParams.get('page') ?? '1')
        const pageSize = parameter(url.searchParams.get('page_size') ?? '10')
        if (pageSize > 100) return validation()
        const filterId = url.searchParams.has('product_id')
          ? parameter(url.searchParams.get('product_id'))
          : undefined
        const hidden = url.searchParams.get('is_hidden')
        if (hidden !== null && hidden !== 'true' && hidden !== 'false') return validation()
        const filtered = rows
          .filter((item) =>
            productMatch
              ? item.product_id === productId && !item.is_hidden
              : (filterId === undefined || item.product_id === filterId) &&
                (hidden === null || item.is_hidden === (hidden === 'true')),
          )
          .sort(
            (left, right) => right.created_at.localeCompare(left.created_at) || right.id - left.id,
          )
        return Response.json({
          items: filtered
            .slice((page - 1) * pageSize, page * pageSize)
            .map((item) => (adminMatch ? item : publicReview(item))),
          total: filtered.length,
          page,
          page_size: pageSize,
        })
      }
      if (method === 'GET' && productMatch?.[2]) {
        if (!existing && !currentProduct?.visible) return productMissing()
        return Response.json({ review: existing ? ownReview(existing) : null })
      }
      if (method === 'GET' && adminMatch && id && !adminMatch[2])
        return existing ? Response.json(existing) : reviewMissing()

      const creating = method === 'POST' && !!productMatch && !productMatch[2]
      const updating = method === 'PUT' && !!ownMatch
      const deleting = method === 'DELETE' && !!ownMatch
      const moderation = method === 'POST' && !!adminMatch?.[2]
      if (!creating && !updating && !deleting && !moderation)
        return error('METHOD_NOT_ALLOWED', 'Метод не поддерживается.', 405)
      let body: Record<string, unknown> = {}
      if (deleting) {
        if (init?.body !== undefined && init.body !== null && init.body !== '') return validation()
      } else {
        const raw: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '')
        if (!record(raw)) return validation()
        body = raw
      }
      const fields = creating
        ? ['rating', 'comment']
        : updating
          ? ['rating', 'comment', 'version']
          : adminMatch?.[2] === 'hide'
            ? ['version', 'reason']
            : ['version']
      if (Object.keys(body).some((key) => !fields.includes(key))) return validation()
      if (creating) {
        if (!currentProduct?.visible) return productMissing()
        const input = reviewCreateBody(body as Parameters<typeof reviewCreateBody>[0])
        if (existing) return error('REVIEW_ALREADY_EXISTS', 'У вас уже есть отзыв.', 409)
        const now = new Date().toISOString()
        const review: AdminReview = {
          ...input,
          comment: input.comment ?? null,
          id: nextId++,
          product_id: productId!,
          product_name: currentProduct.name,
          product_slug: currentProduct.slug,
          author_id: actor!.id,
          author_name: actor!.name,
          version: 1,
          is_hidden: false,
          hidden_reason: null,
          hidden_at: null,
          hidden_by: null,
          created_at: now,
          updated_at: now,
        }
        reviews.push(review)
        persist()
        return Response.json(ownReview(review), { status: 201 })
      }
      if (!existing || (ownMatch && existing.author_id !== actor!.id)) return reviewMissing()
      const version = deleting
        ? parameter(url.searchParams.get('version'))
        : requireReviewId(body.version)
      if (version !== existing.version) return conflict()
      if (deleting) {
        reviews = reviews.filter((item) => item.id !== existing.id)
        persist()
        return new Response(null, { status: 204 })
      }
      const updatedInput = updating
        ? reviewCreateBody(body as Parameters<typeof reviewCreateBody>[0])
        : undefined
      const changes = updatedInput
        ? {
            ...updatedInput,
            comment: updatedInput.comment ?? null,
          }
        : adminMatch?.[2] === 'hide'
          ? { is_hidden: true, hidden_reason: reviewHideReason(body.reason) }
          : { is_hidden: false, hidden_reason: null }
      const changed = Object.entries(changes).some(
        ([key, value]) => existing[key as keyof AdminReview] !== value,
      )
      if (changed && existing.version === Number.MAX_SAFE_INTEGER) return conflict()
      const result: AdminReview = changed
        ? {
            ...existing,
            ...changes,
            version: existing.version + 1,
            updated_at: new Date().toISOString(),
            ...(moderation
              ? {
                  hidden_at: changes.is_hidden ? new Date().toISOString() : null,
                  hidden_by: changes.is_hidden ? actor!.id : null,
                }
              : {}),
          }
        : existing
      reviews = reviews.map((item) => (item.id === result.id ? result : item))
      persist()
      return Response.json(moderation ? result : ownReview(result))
    } catch (failure) {
      if (
        failure instanceof SyntaxError ||
        (failure instanceof ApiError && failure.code === 'VALIDATION_ERROR')
      )
        return validation()
      throw failure
    }
  }
  function renameAuthor(id: number, name: string) {
    reviews = reviews.map((review) =>
      review.author_id === id ? { ...review, author_name: name } : review,
    )
    persist()
  }
  function ratingTotals(productId: number) {
    const visible = reviews.filter((item) => item.product_id === productId && !item.is_hidden)
    const sum = visible.reduce((total, item) => total + item.rating, 0)
    return { sum, count: visible.length }
  }
  function rawAverage(productId: number): number | null {
    const { sum, count } = ratingTotals(productId)
    return count ? sum / count : null
  }
  function rating(productId: number): ProductRating {
    const { sum, count } = ratingTotals(productId)
    return {
      rating_average: count ? Math.round((sum * 10) / count) / 10 : null,
      rating_count: count,
    }
  }
  return { handle, renameAuthor, rating, rawAverage }
}
