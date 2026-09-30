import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router'
import { staffInventoryQuery } from '../entities/inventory/staff'
import { formatOrderDateTime } from '../entities/order/presentation'
import { productPlaceholderUrl } from '../entities/product/image'
import { Breadcrumbs, EmptyState, ErrorState, Input, LoadingState } from '../shared/ui'
import './staff-inventory.css'

const pageSize = 10
const readPage = (value: string | null) => (value && /^[1-9]\d*$/.test(value) ? Number(value) : 1)

function inventoryUrl(page: number, query = '') {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (page > 1) params.set('page', String(page))
  const value = params.toString()
  return value ? `?${value}` : ''
}

export function StaffInventoryPage() {
  const [params, setParams] = useSearchParams()
  const page = readPage(params.get('page'))
  const query = (params.get('q') ?? '').trim().slice(0, 120)
  const inventory = useQuery(staffInventoryQuery(page, query, pageSize))
  const outOfRange = Boolean(
    inventory.data && inventory.data.total > 0 && inventory.data.items.length === 0 && page > 1,
  )

  useEffect(() => {
    if (outOfRange) setParams(inventoryUrl(1, query).replace(/^\?/, ''), { replace: true })
  }, [outOfRange, query, setParams])

  return (
    <div className="container staff-inventory-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Заказы магазина', to: '/staff' },
          { label: 'Склад' },
        ]}
      />
      <header className="staff-inventory-heading">
        <div>
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>Склад</h1>
          <p>Физический остаток, резерв и доступное количество каждой учётной SKU.</p>
        </div>
        <Link className="ui-button ui-button--secondary" to="/staff/products">
          Ассортимент
        </Link>
      </header>
      <form
        className="staff-inventory-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const next = String(data.get('q') ?? '')
            .trim()
            .slice(0, 120)
          setParams(inventoryUrl(1, next).replace(/^\?/, ''))
        }}
      >
        <Input label="Поиск по товару или артикулу" name="q" defaultValue={query} maxLength={120} />
        <button className="ui-button ui-button--secondary" type="submit">
          Найти
        </button>
      </form>

      {inventory.isPending || outOfRange ? (
        <LoadingState label="Загружаем складские остатки…" />
      ) : !inventory.data ? (
        <ErrorState
          title="Не удалось загрузить склад"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void inventory.refetch()
          }}
          retrying={inventory.isFetching}
        />
      ) : inventory.data.total === 0 ? (
        <EmptyState
          title={query ? 'Позиции не найдены' : 'Склад пуст'}
          description={
            query ? 'Измените поисковый запрос.' : 'Складские позиции появятся вместе с товарами.'
          }
        />
      ) : (
        <>
          <section className="staff-inventory-list" aria-label="Складские позиции">
            {inventory.data.items.map((entry) => (
              <article className="staff-inventory-row" key={entry.sku_id}>
                <img
                  src={entry.image_url ?? productPlaceholderUrl}
                  alt=""
                  width="80"
                  height="80"
                  onError={(event) => {
                    event.currentTarget.src = productPlaceholderUrl
                  }}
                />
                <div className="staff-inventory-row__identity">
                  <p className="eyebrow">{entry.article}</p>
                  <h2>
                    <Link to={`/staff/inventory/${entry.sku_id}`}>{entry.product_name}</Link>
                  </h2>
                  <p>{entry.is_active ? 'Активная позиция' : 'Операции недоступны'}</p>
                </div>
                <dl className="staff-inventory-counts">
                  <div>
                    <dt>Физически</dt>
                    <dd>{entry.on_hand}</dd>
                  </div>
                  <div>
                    <dt>В резерве</dt>
                    <dd>{entry.reserved}</dd>
                  </div>
                  <div>
                    <dt>Доступно</dt>
                    <dd>{entry.available}</dd>
                  </div>
                </dl>
                <div className="staff-inventory-row__updated">
                  <span>Обновлено</span>
                  <strong>{formatOrderDateTime(entry.updated_at)}</strong>
                </div>
                <Link className="staff-inventory-row__link" to={`/staff/inventory/${entry.sku_id}`}>
                  Открыть
                </Link>
              </article>
            ))}
          </section>
          <nav className="staff-inventory-pagination" aria-label="Страницы склада">
            {page > 1 ? (
              <Link className="ui-button ui-button--secondary" to={inventoryUrl(page - 1, query)}>
                Предыдущая
              </Link>
            ) : (
              <span />
            )}
            <span>Страница {page}</span>
            {page * pageSize < inventory.data.total ? (
              <Link className="ui-button ui-button--secondary" to={inventoryUrl(page + 1, query)}>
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
