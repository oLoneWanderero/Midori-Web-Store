import { useId, useState } from 'react'
import { Link } from 'react-router'
import type { ProductSummary } from './catalog'
import { productPlaceholderUrl } from './image'
import { ProductRatingSummary } from './ProductRatingSummary'
import './product-card.css'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

export function ProductCard({
  product,
  catalogUrl,
}: {
  product: ProductSummary
  catalogUrl?: string
}) {
  const [failedImageUrl, setFailedImageUrl] = useState<string | null>(null)
  const imageFailed = failedImageUrl === product.image_url
  const ratingId = useId()

  return (
    <article className="product-card" aria-labelledby={`product-${product.id}-name`}>
      <Link
        className="product-card__link"
        to={`/products/${product.id}`}
        state={catalogUrl ? { catalogUrl } : null}
        aria-label={`Открыть товар «${product.name}»`}
        aria-describedby={ratingId}
      >
        <div className="product-card__media" aria-hidden="true">
          <img
            src={imageFailed ? productPlaceholderUrl : product.image_url}
            alt=""
            width="720"
            height="720"
            loading="lazy"
            decoding="async"
            onError={() => setFailedImageUrl(product.image_url)}
          />
        </div>
        <div className="product-card__body">
          <p className="product-card__meta">
            {product.brand} · {product.country}
          </p>
          <h3 id={`product-${product.id}-name`}>{product.name}</h3>
          <ProductRatingSummary rating={product} id={ratingId} />
          <div className="product-card__purchase">
            <p
              className="product-card__price"
              aria-label={`Цена ${currency.format(Number(product.price))}`}
            >
              {currency.format(Number(product.price))}
            </p>
            <p
              className={`product-card__availability ${product.available ? 'product-card__availability--available' : ''}`}
            >
              <span aria-hidden="true" />
              {product.available ? 'В наличии' : 'Нет в наличии'}
            </p>
          </div>
        </div>
      </Link>
    </article>
  )
}
