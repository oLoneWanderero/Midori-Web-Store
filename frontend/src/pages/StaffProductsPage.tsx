import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { staffProductStatuses, staffProductsQuery } from '../entities/product/staff'
import type { StaffProductStatus } from '../entities/product/staff'
import { formatOrderDateTime, formatOrderMoney } from '../entities/order/presentation'
import { productPlaceholderUrl } from '../entities/product/image'
import { ProductLifecycleActions } from '../features/staff/ProductLifecycleActions'
import { Breadcrumbs, EmptyState, ErrorState, Input, LoadingState, Select } from '../shared/ui'
import './staff-products.css'
import '../features/staff/product-status.css'

const statusLabels: Record<StaffProductStatus, string> = {
  DRAFT: 'Черновик',
  PUBLISHED: 'Опубликован',
  ARCHIVED: 'В архиве',
}
const pageSize = 10
const readPage = (value: string | null) => (value && /^[1-9]\d*$/.test(value) ? Number(value) : 1)
const readStatus = (value: string | null) =>
  staffProductStatuses.includes(value as StaffProductStatus)
    ? (value as StaffProductStatus)
    : undefined

function searchValue(page: number, status?: StaffProductStatus, query = '') {
  const params = new URLSearchParams()
  if (status) params.set('status', status.toLowerCase())
  if (query) params.set('q', query)
  if (page > 1) params.set('page', String(page))
  const value = params.toString()
  return value ? `?${value}` : ''
}

export function StaffProductsPage() {
  const [params, setParams] = useSearchParams()
  const page = readPage(params.get('page'))
  const status = readStatus(params.get('status')?.toUpperCase() ?? null)
  const query = (params.get('q') ?? '').trim().slice(0, 120)
  const products = useQuery(staffProductsQuery(page, status, query, pageSize))
  const [actionError, setActionError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const outOfRange = Boolean(
    products.data && products.data.total > 0 && products.data.items.length === 0 && page > 1,
  )

  useEffect(() => {
    if (outOfRange) setParams(searchValue(1, status, query).replace(/^\?/, ''), { replace: true })
  }, [outOfRange, query, setParams, status])

  const update = (nextStatus: StaffProductStatus | undefined, nextQuery = query) =>
    setParams(searchValue(1, nextStatus, nextQuery).replace(/^\?/, ''))
  return (
    <div className="container staff-products-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Заказы магазина', to: '/staff' },
          { label: 'Ассортимент' },
        ]}
      />
      <header className="staff-products-heading">
        <div>
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>Ассортимент</h1>
          <p>Карточки товаров, публикация и изображения интернет-витрины.</p>
        </div>
        <div className="staff-products-heading__actions">
          <Link className="ui-button ui-button--secondary" to="/staff/brands">
            Бренды
          </Link>
          <Link className="ui-button ui-button--secondary" to="/staff/inventory">
            Склад
          </Link>
          <Link className="ui-button ui-button--primary" to="/staff/products/new">
            Добавить товар
          </Link>
        </div>
      </header>
      {actionError && (
        <p className="staff-products-message staff-products-message--error" role="alert">
          {actionError}
        </p>
      )}
      {notice && (
        <p className="staff-products-message" role="status">
          {notice}
        </p>
      )}
      <form
        className="staff-products-filters"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          update(
            status,
            String(data.get('q') ?? '')
              .trim()
              .slice(0, 120),
          )
        }}
      >
        <Input
          label="Поиск по названию или артикулу"
          name="q"
          defaultValue={query}
          maxLength={120}
        />
        <Select
          label="Состояние"
          value={status ?? ''}
          onChange={(event) => update(readStatus(event.target.value || null))}
        >
          <option value="">Все состояния</option>
          {staffProductStatuses.map((item) => (
            <option key={item} value={item}>
              {statusLabels[item]}
            </option>
          ))}
        </Select>
        <button className="ui-button ui-button--secondary" type="submit">
          Найти
        </button>
      </form>

      {products.isPending || outOfRange ? (
        <LoadingState label="Загружаем ассортимент…" />
      ) : !products.data ? (
        <ErrorState
          title="Не удалось загрузить ассортимент"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void products.refetch()
          }}
          retrying={products.isFetching}
        />
      ) : products.data.total === 0 ? (
        <EmptyState
          title={query || status ? 'Товары не найдены' : 'Ассортимент пуст'}
          description={
            query || status ? 'Измените поиск или фильтр.' : 'Добавьте первую карточку товара.'
          }
          action={
            <Link className="ui-button ui-button--primary" to="/staff/products/new">
              Добавить товар
            </Link>
          }
        />
      ) : (
        <>
          <section className="staff-product-list" aria-label="Товары магазина">
            {products.data.items.map((product) => (
              <article className="staff-product-row" key={product.id}>
                <img
                  src={product.image_url ?? productPlaceholderUrl}
                  alt=""
                  width="96"
                  height="96"
                  onError={(event) => {
                    event.currentTarget.src = productPlaceholderUrl
                  }}
                />
                <div className="staff-product-row__identity">
                  <p className="eyebrow">{product.sku}</p>
                  <h2>
                    <Link to={`/staff/products/${product.id}`}>{product.name}</Link>
                  </h2>
                  <p>
                    {product.brand_name} · {product.category_name}
                  </p>
                </div>
                <dl>
                  <div>
                    <dt>Цена</dt>
                    <dd>{formatOrderMoney(product.price)}</dd>
                  </div>
                  <div>
                    <dt>Обновлён</dt>
                    <dd>{formatOrderDateTime(product.updated_at)}</dd>
                  </div>
                </dl>
                <div
                  className={`staff-product-status staff-product-status--${product.status.toLowerCase()}`}
                >
                  <span>Состояние</span>
                  <strong>{statusLabels[product.status]}</strong>
                </div>
                <div className="staff-product-row__actions">
                  <Link
                    className="ui-button ui-button--secondary"
                    to={`/staff/products/${product.id}`}
                  >
                    Редактировать
                  </Link>
                  <ProductLifecycleActions
                    product={product}
                    onError={(error) => {
                      setNotice(undefined)
                      setActionError(error)
                    }}
                    onRestored={() => setNotice('Товар восстановлен в черновики.')}
                    onDeleted={() => setNotice('Товар удалён.')}
                  />
                </div>
              </article>
            ))}
          </section>
          <nav className="staff-products-pagination" aria-label="Страницы ассортимента">
            {page > 1 ? (
              <Link
                className="ui-button ui-button--secondary"
                to={searchValue(page - 1, status, query)}
              >
                Предыдущая
              </Link>
            ) : (
              <span />
            )}
            <span>Страница {page}</span>
            {page * pageSize < products.data.total ? (
              <Link
                className="ui-button ui-button--secondary"
                to={searchValue(page + 1, status, query)}
              >
                Следующая
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </>
      )}
    </div>
  )
}
