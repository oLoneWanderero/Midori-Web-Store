import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProductRatingSummary } from './ProductRatingSummary'

describe('ProductRatingSummary', () => {
  it.each([
    [1, '1,0'],
    [4, '4,0'],
    [4.3, '4,3'],
    [5, '5,0'],
  ])('shows %s with one Russian decimal digit and an accessible explanation', (average, text) => {
    render(<ProductRatingSummary rating={{ rating_average: average, rating_count: 25 }} />)
    const rating = screen.getByRole('img', { name: `Средняя оценка ${text} из 5. 25 оценок.` })
    expect(rating).toBeVisible()
    expect(screen.getByText(`${text} / 5`)).toBeVisible()
    expect(screen.getByText('25 оценок')).toBeVisible()
    expect(rating.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(rating).not.toHaveAttribute('tabindex')
  })

  it.each([
    [1, 'оценка'],
    [2, 'оценки'],
    [5, 'оценок'],
    [11, 'оценок'],
    [21, 'оценка'],
    [22, 'оценки'],
    [25, 'оценок'],
    [101, 'оценка'],
    [111, 'оценок'],
  ])('uses the rating count, including scores without comments: %s %s', (count, word) => {
    render(<ProductRatingSummary rating={{ rating_average: 4.3, rating_count: count }} />)
    expect(screen.getByText(`${count} ${word}`)).toBeVisible()
    expect(screen.getByRole('img')).toHaveAccessibleName(
      `Средняя оценка 4,3 из 5. ${count} ${word}.`,
    )
  })

  it('shows the largest safe count without abbreviating or losing digits', () => {
    render(
      <ProductRatingSummary
        rating={{ rating_average: 5, rating_count: Number.MAX_SAFE_INTEGER }}
      />,
    )
    const rating = screen.getByRole('img')
    expect(rating.textContent?.replace(/\s/g, '')).toContain('9007199254740991')
    expect(rating).toHaveAccessibleName(/9\s007\s199\s254\s740\s991/)
  })

  it('shows a clear empty state and removes the previous score after rerendering', () => {
    const { rerender } = render(
      <ProductRatingSummary rating={{ rating_average: 4.3, rating_count: 25 }} />,
    )
    rerender(<ProductRatingSummary rating={{ rating_average: null, rating_count: 0 }} />)
    expect(screen.getByText('Нет оценок')).toBeVisible()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.queryByText(/0,0|25 оценок|★/)).not.toBeInTheDocument()
  })
})
