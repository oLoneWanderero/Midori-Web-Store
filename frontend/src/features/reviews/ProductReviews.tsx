import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useSearchParams } from 'react-router'
import { productReviewsKey, reviewQueries } from '../../entities/review/queries'
import { ReviewCard } from '../../entities/review/ReviewCard'
import { ApiError } from '../../shared/api/errors'
import { Button, EmptyState, ErrorState, LoadingState, Pagination } from '../../shared/ui'
import './product-reviews.css'
import { ReviewAvailability } from './availability'

const pageSize = 10

export function ProductReviews({
  productId,
  children,
  productUnavailable = false,
}: {
  productId: number
  children?: ReactNode
  productUnavailable?: boolean
}) {
  const location = useLocation()
  const [search, setSearch] = useSearchParams()
  const values = search.getAll('reviews_page')
  const validPage =
    values.length === 1 && /^[1-9]\d*$/.test(values[0]!) && Number.isSafeInteger(Number(values[0]))
  const page = validPage ? Number(values[0]) : 1
  const canonicalize = values.length > 0 && (!validPage || page === 1)
  const title = useRef<HTMLHeadingElement>(null)
  const previousPage = useRef(page)
  const client = useQueryClient()
  const reviews = useQuery({
    ...reviewQueries.product(productId, { page, pageSize }),
    enabled: !productUnavailable,
  })
  const unavailable =
    productUnavailable ||
    (reviews.error instanceof ApiError && reviews.error.code === 'PRODUCT_NOT_FOUND')
  const totalPages = reviews.data ? Math.ceil(reviews.data.total / pageSize) : 0
  useEffect(() => {
    if (!productUnavailable) return
    void client.cancelQueries({ queryKey: productReviewsKey(productId) })
    client.removeQueries({ queryKey: productReviewsKey(productId) })
  }, [client, productId, productUnavailable])

  const goToPage = (nextPage: number) => {
    void setSearch(
      (current) => {
        const next = new URLSearchParams(current)
        if (nextPage === 1) next.delete('reviews_page')
        else next.set('reviews_page', String(nextPage))
        return next
      },
      { preventScrollReset: true, state: location.state },
    )
  }

  useEffect(() => {
    if (canonicalize)
      void setSearch(
        (current) => {
          const next = new URLSearchParams(current)
          next.delete('reviews_page')
          return next
        },
        { replace: true, preventScrollReset: true, state: location.state },
      )
  }, [canonicalize, location.state, setSearch])

  useEffect(() => {
    if (previousPage.current !== page) {
      title.current?.focus()
      previousPage.current = page
    }
  }, [page])

  return (
    <section className="product-reviews" aria-labelledby="product-reviews-title">
      <div className="product-reviews__heading">
        <h2 id="product-reviews-title" ref={title} tabIndex={-1}>
          Отзывы
        </h2>
        {reviews.isSuccess && !unavailable && (
          <p role="status">Всего отзывов: {reviews.data.total}</p>
        )}
      </div>
      {productUnavailable ? (
        <EmptyState
          title="Отзывы недоступны"
          description="Товар больше недоступен в каталоге. Своим отзывом можно управлять после входа."
        />
      ) : reviews.isPending ? (
        <LoadingState label="Загружаем отзывы…" />
      ) : reviews.isError ? (
        <ErrorState
          title={unavailable ? 'Отзывы недоступны' : 'Не удалось загрузить отзывы'}
          description={
            unavailable
              ? 'Товар больше недоступен в каталоге.'
              : 'Проверьте соединение и попробуйте ещё раз.'
          }
          onRetry={() => {
            void reviews.refetch()
          }}
          retrying={reviews.isFetching}
        />
      ) : page > Math.max(1, totalPages) ? (
        <EmptyState
          title="На этой странице нет отзывов"
          description="Список мог измениться. Вернитесь к первой странице."
          action={
            <Button variant="secondary" onClick={() => goToPage(1)}>
              К первой странице
            </Button>
          }
        />
      ) : reviews.data.total === 0 ? (
        <EmptyState
          title="Отзывов пока нет"
          description="Оценки и комментарии появятся здесь после публикации."
        />
      ) : (
        <>
          <ul className="product-reviews__list" aria-label="Отзывы о товаре">
            {reviews.data.items.map((review) => (
              <li key={review.id}>
                <ReviewCard review={review} />
              </li>
            ))}
          </ul>
          {totalPages > 1 && (
            <Pagination
              label="Страницы отзывов"
              className="product-reviews__pagination"
              page={page}
              totalPages={totalPages}
              previous={
                <Button
                  variant="secondary"
                  disabled={page === 1 || reviews.isFetching}
                  onClick={() => goToPage(page - 1)}
                  aria-label="Предыдущая страница отзывов"
                >
                  Предыдущая
                </Button>
              }
              next={
                <Button
                  variant="secondary"
                  disabled={page === totalPages || reviews.isFetching}
                  onClick={() => goToPage(page + 1)}
                  aria-label="Следующая страница отзывов"
                >
                  Следующая
                </Button>
              }
            />
          )}
        </>
      )}
      <ReviewAvailability value={unavailable}>{children}</ReviewAvailability>
    </section>
  )
}
