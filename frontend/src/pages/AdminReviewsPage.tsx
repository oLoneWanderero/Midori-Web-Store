import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { z } from 'zod'
import { currentUserQuery } from '../entities/user/model'
import { reviewQueries } from '../entities/review/queries'
import type { AdminReviewFilters } from '../entities/review/model'
import {
  adminReviewFilterSchema,
  readAdminReviewParams,
  writeAdminReviewParams,
} from '../features/reviews/admin-model'
import { AdminReviewList } from '../features/reviews/AdminReviewList'
import { useSessionScope } from '../features/auth/useSessionScope'
import { isReviewSessionFailure, synchronizeReviewSession } from '../features/reviews/session'
import { ReviewSessionMessage } from '../features/reviews/ReviewSessionMessage'
import {
  Breadcrumbs,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Select,
} from '../shared/ui'
import './management.css'

function ReviewFilters({
  filters,
  onApply,
}: {
  filters: AdminReviewFilters
  onApply: (filters: AdminReviewFilters) => void
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<z.infer<typeof adminReviewFilterSchema>>({
    resolver: zodResolver(adminReviewFilterSchema),
    defaultValues: {
      product: filters.productId === undefined ? '' : String(filters.productId),
      visibility: filters.isHidden === undefined ? 'all' : filters.isHidden ? 'hidden' : 'visible',
    },
  })
  const apply = handleSubmit((values) =>
    onApply({
      page: 1,
      ...(values.product === '' ? {} : { productId: Number(values.product) }),
      ...(values.visibility === 'all' ? {} : { isHidden: values.visibility === 'hidden' }),
    }),
  )
  return (
    <form
      className="management-filters admin-review-filters"
      noValidate
      onSubmit={(event) => {
        void apply(event)
      }}
    >
      <Input
        label="Номер товара"
        inputMode="numeric"
        placeholder="Любой товар"
        error={errors.product?.message}
        {...register('product')}
      />
      <Select label="Состояние модерации" {...register('visibility')}>
        <option value="all">Все отзывы</option>
        <option value="visible">Не скрытые</option>
        <option value="hidden">Скрытые</option>
      </Select>
      <Button type="submit" variant="secondary">
        Применить
      </Button>
    </form>
  )
}

export function AdminReviewsPage() {
  const [search, setSearch] = useSearchParams()
  const filters = readAdminReviewParams(search)
  const canonical = writeAdminReviewParams(filters).toString()
  const currentSearch = search.toString()
  const title = useRef<HTMLHeadingElement>(null)
  const previousSearch = useRef(canonical)
  const current = useQuery(currentUserQuery)
  const client = useQueryClient()
  const scope = useSessionScope()
  const actor = current.isError || scope.changing ? null : (current.data ?? null)
  const reviews = useQuery(reviewQueries.adminList(actor, filters))
  useEffect(() => {
    if (reviews.isError && isReviewSessionFailure(reviews.error))
      void synchronizeReviewSession(client, reviews.error, scope)
  }, [client, reviews.isError, reviews.error, scope])
  const page = filters.page ?? 1
  const pages = reviews.data ? Math.ceil(reviews.data.total / 10) : 0
  useEffect(() => {
    if (currentSearch !== canonical) void setSearch(canonical, { replace: true })
  }, [currentSearch, canonical, setSearch])
  useEffect(() => {
    if (previousSearch.current !== canonical) title.current?.focus()
    previousSearch.current = canonical
  }, [canonical])
  if (scope.changing || current.isPending)
    return (
      <div className="container management-page">
        <LoadingState label="Проверяем доступ…" />
      </div>
    )
  if (current.isError && isReviewSessionFailure(current.error))
    return <ReviewSessionMessage error={current.error} />
  if (reviews.isError && isReviewSessionFailure(reviews.error))
    return <ReviewSessionMessage error={reviews.error} />
  if (!actor || actor.role !== 'ADMIN')
    return (
      <div className="container management-page">
        <ErrorState
          title="Недостаточно прав"
          description="Модерация отзывов доступна администратору."
        />
      </div>
    )
  return (
    <div className="container management-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Администрирование', to: '/admin' },
          { label: 'Отзывы' },
        ]}
      />
      <div className="management-heading">
        <div>
          <p className="eyebrow">АДМИНИСТРИРОВАНИЕ</p>
          <h1 ref={title} tabIndex={-1}>
            Модерация отзывов
          </h1>
          <p>Отзывы покупателей, причины скрытия и восстановление.</p>
        </div>
      </div>
      <ReviewFilters
        key={canonical}
        filters={filters}
        onApply={(next) => {
          void setSearch(writeAdminReviewParams(next))
        }}
      />
      {reviews.isPending ? (
        <LoadingState label="Загружаем отзывы для модерации…" />
      ) : reviews.isError ? (
        <ErrorState
          title="Не удалось загрузить отзывы"
          onRetry={() => {
            void reviews.refetch()
          }}
          retrying={reviews.isFetching}
        />
      ) : page > Math.max(1, pages) ? (
        <EmptyState
          title="На этой странице нет отзывов"
          action={
            <Button
              variant="secondary"
              onClick={() => {
                void setSearch(writeAdminReviewParams({ ...filters, page: 1 }))
              }}
            >
              К первой странице
            </Button>
          }
        />
      ) : reviews.data.total === 0 ? (
        <EmptyState title="Отзывы не найдены" description="Попробуйте изменить фильтры." />
      ) : (
        <>
          <p className="admin-review-total" role="status">
            Найдено отзывов: {reviews.data.total}
          </p>
          <AdminReviewList
            key={`${actor.id}:${actor.role}:${scope.revision}:${canonical}`}
            items={reviews.data.items}
            actor={actor}
            fallbackFocusRef={title}
          />
          {pages > 1 && (
            <nav className="management-pagination" aria-label="Страницы модерации отзывов">
              {page > 1 && (
                <Link
                  className="ui-button ui-button--secondary"
                  to={`?${writeAdminReviewParams({ ...filters, page: page - 1 })}`}
                >
                  Предыдущая
                </Link>
              )}
              <span>
                Страница {page} из {pages}
              </span>
              {page < pages && (
                <Link
                  className="ui-button ui-button--secondary"
                  to={`?${writeAdminReviewParams({ ...filters, page: page + 1 })}`}
                >
                  Следующая
                </Link>
              )}
            </nav>
          )}
        </>
      )}
      <Link className="ui-button ui-button--secondary management-back" to="/admin">
        К администрированию
      </Link>
    </div>
  )
}
