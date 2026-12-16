import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useSearchParams } from 'react-router'
import { filtersQuery, productsQuery } from '../../entities/product/catalog'
import { ProductCard } from '../../entities/product/ProductCard'
import { Button, EmptyState, ErrorState, LoadingState, Select } from '../../shared/ui'
import { FiltersForm } from './FiltersForm'
import { pageSize, readCatalogParams, sortOptions, writeCatalogParams } from './params'
import type { CatalogParams } from './params'
import './results.css'

export function CatalogResults({ categorySlug }: { categorySlug: string | undefined }) {
  const location = useLocation()
  const [search, setSearch] = useSearchParams()
  const params = readCatalogParams(search)
  const canonical = writeCatalogParams(params).toString()
  const currentSearch = search.toString()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const previousSearch = useRef(canonical)
  const query = new URLSearchParams(canonical)
  query.set('page', String(params.page))
  query.set('page_size', String(pageSize))
  query.set('sort', params.sort)
  if (categorySlug) query.set('category', categorySlug)
  const products = useQuery(productsQuery(query.toString(), params.page, pageSize))
  const filters = useQuery(filtersQuery())
  const apply = (next: CatalogParams) => {
    void setSearch(writeCatalogParams(next))
  }
  const totalPages = products.data ? Math.ceil(products.data.total / pageSize) : 0

  useEffect(() => {
    if (currentSearch !== canonical)
      void setSearch(new URLSearchParams(canonical), { replace: true })
  }, [canonical, currentSearch, setSearch])
  useEffect(() => {
    if (previousSearch.current !== canonical) {
      titleRef.current?.focus()
      previousSearch.current = canonical
    }
  }, [canonical])

  const pages = [
    ...new Set([
      1,
      ...Array.from({ length: 5 }, (_, index) => params.page - 2 + index),
      totalPages,
    ]),
  ]
    .filter((page) => page > 0 && page <= totalPages)
    .sort((a, b) => a - b)
  const pageLink = (page: number) => `?${writeCatalogParams({ ...params, page }).toString()}`

  return (
    <section className="catalog-results" aria-labelledby="catalog-results-title">
      <h2 id="catalog-results-title" ref={titleRef} tabIndex={-1}>
        Товары
      </h2>
      {params.q && (
        <p className="catalog-query">
          Поиск: «{params.q}»{' '}
          <Button variant="ghost" onClick={() => apply({ ...params, q: '', page: 1 })}>
            Убрать запрос
          </Button>
        </p>
      )}
      <section className="catalog-filters" aria-labelledby="catalog-filters-title">
        <h3 id="catalog-filters-title">Фильтры</h3>
        {filters.isPending ? (
          <LoadingState label="Загружаем фильтры…" />
        ) : filters.isError ? (
          <ErrorState
            title="Не удалось загрузить фильтры"
            onRetry={() => {
              void filters.refetch()
            }}
            retrying={filters.isFetching}
          />
        ) : (
          <FiltersForm
            key={`${canonical}:${filters.data.price_range?.min}:${filters.data.price_range?.max}`}
            params={params}
            options={filters.data}
            onApply={apply}
          />
        )}
      </section>
      <div className="catalog-results__toolbar">
        <p role="status">
          {products.isPending
            ? 'Ищем товары…'
            : products.isError
              ? 'Список не загружен'
              : `Найдено: ${products.data.total}`}
        </p>
        <Select
          label="Сортировка"
          value={params.sort}
          onChange={(event) =>
            apply({ ...params, sort: event.target.value as CatalogParams['sort'], page: 1 })
          }
        >
          {sortOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </div>
      {products.isPending ? (
        <LoadingState label="Загружаем товары…" />
      ) : products.isError ? (
        <ErrorState
          title="Не удалось загрузить товары"
          onRetry={() => {
            void products.refetch()
          }}
          retrying={products.isFetching}
        />
      ) : params.page > Math.max(1, totalPages) ? (
        <EmptyState
          title="Такой страницы нет"
          description="Вернитесь к первой странице результатов."
          action={
            <Link className="ui-button ui-button--secondary" to={pageLink(1)}>
              На первую страницу
            </Link>
          }
        />
      ) : products.data.total === 0 ? (
        <EmptyState
          title="Ничего не найдено"
          description="Попробуйте изменить запрос или условия поиска."
          action={
            <Button
              variant="secondary"
              onClick={() => apply(readCatalogParams(new URLSearchParams()))}
            >
              Сбросить условия
            </Button>
          }
        />
      ) : (
        <>
          <ul className="catalog-product-grid" aria-label="Результаты поиска">
            {products.data.items.map((product) => (
              <li key={product.id}>
                <ProductCard
                  product={product}
                  catalogUrl={`${location.pathname}${location.search}`}
                />
              </li>
            ))}
          </ul>
          {totalPages > 1 && (
            <nav className="catalog-pagination" aria-label="Страницы каталога">
              {params.page > 1 && (
                <Link to={pageLink(params.page - 1)} aria-label="Предыдущая страница">
                  ←
                </Link>
              )}
              {pages.map((page, index) => (
                <span className="catalog-pagination__item" key={page}>
                  {index > 0 && page - pages[index - 1]! > 1 && <span aria-hidden="true">…</span>}
                  <Link
                    to={pageLink(page)}
                    aria-label={`Страница ${page}`}
                    aria-current={page === params.page ? 'page' : undefined}
                  >
                    {page}
                  </Link>
                </span>
              ))}
              {params.page < totalPages && (
                <Link to={pageLink(params.page + 1)} aria-label="Следующая страница">
                  →
                </Link>
              )}
            </nav>
          )}
        </>
      )}
    </section>
  )
}
