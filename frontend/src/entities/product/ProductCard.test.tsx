import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ProductCard } from './ProductCard'
import type { ProductSummary } from './catalog'

const product: ProductSummary = {
  id: 1,
  slug: 'facial-cleansing-foam-aki-1',
  name: 'Пенка для умывания Aki',
  brand: 'Aki',
  country: 'Япония',
  price: '480.00',
  image_url: '/images/products/care.jpg',
  available: true,
  rating_average: null,
  rating_count: 0,
}
const view = (value = product) => (
  <MemoryRouter>
    <ProductCard product={value} catalogUrl="/catalog/cleansing?country=JP" />
  </MemoryRouter>
)

describe('ProductCard', () => {
  it('shows an image, price, and availability without an exact stock count or cart action', () => {
    const { container } = render(view())
    const image = container.querySelector('img')
    expect(image).not.toBeNull()
    expect(image).toHaveAttribute('src', product.image_url)
    expect(image).toHaveAttribute('alt', '')
    expect(image).toHaveAttribute('loading', 'lazy')
    expect(screen.getByLabelText(/Цена 480,00/)).toBeVisible()
    expect(screen.getByText('В наличии')).toBeVisible()
    expect(screen.getByText('Нет оценок')).toBeVisible()
    expect(screen.getByRole('link')).toHaveAccessibleDescription('Нет оценок')
    expect(screen.queryByText(/\d+\s*(шт|ед)/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: `Открыть товар «${product.name}»` })).toHaveAttribute(
      'href',
      `/products/${product.id}`,
    )
  })

  it('shows the server rating and describes it on the existing product link', () => {
    render(view({ ...product, rating_average: 4.3, rating_count: 25 }))
    const description = 'Средняя оценка 4,3 из 5. 25 оценок.'
    expect(screen.getByRole('img', { name: description })).toBeVisible()
    expect(screen.getByRole('link')).toHaveAccessibleDescription(description)
    expect(screen.getByRole('link')).toHaveAccessibleName(`Открыть товар «${product.name}»`)
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('shows the unavailable state and replaces a failed image', () => {
    const { container, rerender } = render(view({ ...product, available: false }))
    expect(screen.getByText('Нет в наличии')).toBeVisible()
    fireEvent.error(container.querySelector('img')!)
    expect(container.querySelector('img')).toHaveAttribute('src', '/images/product-placeholder.svg')
    rerender(view({ ...product, image_url: '/images/products/home.jpg', available: false }))
    expect(container.querySelector('img')).toHaveAttribute('src', '/images/products/home.jpg')
  })
})
