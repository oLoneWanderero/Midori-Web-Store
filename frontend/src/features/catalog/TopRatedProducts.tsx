import { useQuery } from '@tanstack/react-query'
import { productsQuery } from '../../entities/product/catalog'
import { ProductCard } from '../../entities/product/ProductCard'
import { ErrorState, LoadingState } from '../../shared/ui'
import { pageSize } from './params'
import './results.css'

export function TopRatedProducts() {
  const products = useQuery({
    ...productsQuery('sort=rating_desc', 1, pageSize),
    select: ({ items }) => items.filter((product) => product.rating_count > 0).slice(0, 4),
  })

  if (products.data?.length === 0) return null

  return (
    <section className="top-rated-products" aria-labelledby="top-rated-title">
      <h2 id="top-rated-title">Товары с высоким рейтингом</h2>
      {products.isPending ? (
        <LoadingState label="Загружаем товары…" />
      ) : products.isLoadingError ? (
        <ErrorState
          title="Не удалось загрузить товары"
          onRetry={() => {
            void products.refetch()
          }}
          retrying={products.isFetching}
        />
      ) : (
        <ul className="catalog-product-grid">
          {products.data.map((product) => (
            <li key={product.id}>
              <ProductCard product={product} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
