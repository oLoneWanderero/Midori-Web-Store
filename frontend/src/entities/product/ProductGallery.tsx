import { useState } from 'react'
import type { ProductImage } from './detail'
import { productPlaceholderUrl } from './image'

export function ProductGallery({
  images,
  productName,
}: {
  images: ProductImage[]
  productName: string
}) {
  const [selectedId, setSelectedId] = useState(images[0]?.id)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const selected = images.find((image) => image.id === selectedId) ?? images[0]

  return (
    <section className="product-gallery" aria-label={`Фотографии товара «${productName}»`}>
      <div className="product-gallery__main">
        <img
          src={!selected || failedUrl === selected.url ? productPlaceholderUrl : selected.url}
          alt={
            !selected || failedUrl === selected.url
              ? `Изображение товара «${productName}» недоступно`
              : selected.alt || productName
          }
          width="720"
          height="720"
          decoding="async"
          onError={() => selected && setFailedUrl(selected.url)}
        />
      </div>
      {images.length > 1 && (
        <div className="product-gallery__thumbnails" aria-label="Выбор изображения">
          {images.map((image, index) => (
            <button
              key={image.id}
              type="button"
              className="product-gallery__thumbnail"
              aria-label={`Показать изображение ${index + 1}`}
              aria-pressed={image.id === selected?.id}
              onClick={() => setSelectedId(image.id)}
            >
              <img
                src={image.url}
                alt=""
                width="112"
                height="112"
                loading="lazy"
                decoding="async"
                onError={(event) => {
                  event.currentTarget.src = productPlaceholderUrl
                }}
              />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
