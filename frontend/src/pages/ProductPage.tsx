import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useParams } from 'react-router'
import { productDetailQuery, productSlugPattern } from '../entities/product/detail'
import { ProductGallery } from '../entities/product/ProductGallery'
import { ProductPurchasePanel } from '../features/product/ProductPurchasePanel'
import { ProductReviews } from '../features/reviews/ProductReviews'
import { ReviewComposer } from '../features/reviews/ReviewComposer'
import { ApiError } from '../shared/api'
import { Breadcrumbs, EmptyState, ErrorState, LoadingState } from '../shared/ui'
import './product.css'

function catalogReturn(state: unknown): string | undefined {
  if (
    typeof state !== 'object' ||
    state === null ||
    !('catalogUrl' in state) ||
    typeof state.catalogUrl !== 'string'
  )
    return undefined
  return /^\/catalog(?:\/|\?|$)/.test(state.catalogUrl) && !state.catalogUrl.startsWith('//')
    ? state.catalogUrl
    : undefined
}

export function ProductPage() {
  const { productSlug = '' } = useParams()
  const location = useLocation()
  const validSlug = productSlugPattern.test(productSlug)
  const product = useQuery({ ...productDetailQuery(productSlug || 'invalid'), enabled: validSlug })
  const returnUrl = catalogReturn(location.state)
  const missing = !validSlug || (product.error instanceof ApiError && product.error.status === 404)

  if (missing)
    return (
      <div className="container product-page">
        <Breadcrumbs
          items={[
            { label: 'Главная', to: '/' },
            { label: 'Каталог', to: '/catalog' },
            { label: 'Товар не найден' },
          ]}
        />
        <div className="product-page__state">
          <EmptyState
            title="Товар не найден"
            description="Проверьте адрес или вернитесь в каталог."
            action={
              <Link className="ui-button ui-button--secondary" to="/catalog">
                В каталог
              </Link>
            }
          />
        </div>
      </div>
    )
  if (product.isPending)
    return (
      <div className="container product-page">
        <Breadcrumbs
          items={[
            { label: 'Главная', to: '/' },
            { label: 'Каталог', to: '/catalog' },
            { label: 'Товар' },
          ]}
        />
        <div className="product-page__state">
          <LoadingState label="Загружаем товар…" />
        </div>
      </div>
    )
  if (product.isError)
    return (
      <div className="container product-page">
        <Breadcrumbs
          items={[
            { label: 'Главная', to: '/' },
            { label: 'Каталог', to: '/catalog' },
            { label: 'Товар' },
          ]}
        />
        <div className="product-page__state">
          <ErrorState
            title="Не удалось загрузить товар"
            description="Проверьте соединение и попробуйте ещё раз."
            onRetry={() => {
              void product.refetch()
            }}
            retrying={product.isFetching}
          />
        </div>
      </div>
    )

  const details = product.data
  return (
    <div className="container product-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Каталог', to: '/catalog' },
          { label: details.category.name, to: `/catalog/${details.category.slug}` },
          { label: details.name },
        ]}
      />
      {returnUrl && (
        <Link className="product-page__back" to={returnUrl}>
          ← К результатам
        </Link>
      )}
      <div className="product-hero">
        <ProductGallery images={details.images} productName={details.name} />
        <section className="product-summary" aria-labelledby="product-title">
          <p className="eyebrow">{details.category.name}</p>
          <h1 id="product-title">{details.name}</h1>
          <p className="product-summary__meta">
            {details.brand} · {details.country}
          </p>
          <ProductPurchasePanel key={details.sku.id} sku={details.sku} />
        </section>
      </div>
      <div className="product-information">
        {details.description.trim() && (
          <section>
            <h2>Описание</h2>
            <p>{details.description}</p>
          </section>
        )}
        {details.ingredients.trim() && (
          <section>
            <h2>Состав и материалы</h2>
            <p>{details.ingredients}</p>
          </section>
        )}
        <section className="product-characteristics">
          <h2>Характеристики</h2>
          <dl>
            <div>
              <dt>Бренд</dt>
              <dd>{details.brand}</dd>
            </div>
            <div>
              <dt>Страна происхождения</dt>
              <dd>{details.country}</dd>
            </div>
            {details.manufacturer.trim() && (
              <div>
                <dt>Производитель</dt>
                <dd>{details.manufacturer}</dd>
              </div>
            )}
            {details.characteristics.map((item) => (
              <div key={item.label}>
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <ProductReviews key={details.id} productId={details.id}>
        <ReviewComposer productId={details.id} />
      </ProductReviews>
    </div>
  )
}
