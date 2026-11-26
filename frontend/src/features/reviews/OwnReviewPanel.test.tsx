import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUserQueryKey } from '../../entities/user/model'
import { reviewQueries } from '../../entities/review/queries'
import { ownReviewFixture, reviewCustomer } from '../../test/reviews'
import { ReviewComposer } from './ReviewComposer'
import { ProductReviews } from './ProductReviews'

function setup(withPublic = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  client.setQueryData(currentUserQueryKey, reviewCustomer)
  const composer = <ReviewComposer productId={7} />
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/products/7?reviews_page=2']}>
        {withPublic ? <ProductReviews productId={7}>{composer}</ProductReviews> : composer}
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

describe('own review independent of the public list', () => {
  beforeEach(() =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ review: ownReviewFixture })),
    ),
  )
  afterEach(() => vi.unstubAllGlobals())
  it('loads its own endpoint without public pagination and prevents another creation form', async () => {
    setup()
    expect(await screen.findByRole('region', { name: 'Ваш сохранённый отзыв' })).toBeVisible()
    expect(screen.getByText('Мой отзыв.')).toBeVisible()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Изменить отзыв' })).toBeEnabled()
    const url = new URL(vi.mocked(fetch).mock.calls[0]![0].toString())
    expect(url.pathname).toBe('/api/v1/products/7/reviews/me')
    expect(url.search).toBe('')
  })
  it('shows a hidden reason as plain text and prefills an edit without restoring or saving', async () => {
    const reason = '<b>Причина скрытия</b>'
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        review: {
          ...ownReviewFixture,
          is_hidden: true,
          hidden_reason: reason,
          comment: null,
          rating: 3,
        },
      }),
    )
    setup()
    expect(await screen.findByRole('heading', { name: 'Отзыв скрыт' })).toBeVisible()
    expect(screen.getByText(reason)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Изменить отзыв' }))
    expect(screen.getByRole('heading', { name: 'Редактирование отзыва' })).toBeVisible()
    expect(screen.getByRole('radio', { name: '3 из 5' })).toBeChecked()
    expect(screen.getByRole('textbox')).toHaveValue('')
    expect(screen.getByText(/Изменение оценки или текста не отменяет скрытие/)).toBeVisible()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Новая редакция' } })
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    expect(await screen.findByRole('region', { name: 'Предпросмотр отзыва' })).toBeVisible()
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Восстановить отзыв' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Отменить изменения' }))
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
  it('keeps own data readable when the public product becomes unavailable', async () => {
    vi.mocked(fetch).mockImplementation(async (input) =>
      String(input).includes('/reviews/me')
        ? Response.json({ review: ownReviewFixture })
        : Response.json(
            { error: { code: 'PRODUCT_NOT_FOUND', message: 'internal' } },
            { status: 404 },
          ),
    )
    setup(true)
    expect(await screen.findByRole('heading', { name: 'Отзывы недоступны' })).toBeVisible()
    expect(await screen.findByRole('region', { name: 'Ваш сохранённый отзыв' })).toBeVisible()
  })
  it('does not replace an error by a new-review form and retries the own endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json({ error: { code: 'UNAVAILABLE', message: 'private trace' } }, { status: 503 }),
    )
    setup()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось загрузить ваш отзыв')
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(screen.queryByText('private trace')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('Мой отзыв.')).toBeVisible()
  })
  it('preserves the edit snapshot on refetch and exposes a version change', async () => {
    const client = setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    expect(screen.getByRole('textbox')).toHaveValue('Мой отзыв.')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Мой черновик' } })
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ review: { ...ownReviewFixture, version: 2, comment: 'Другая вкладка' } }),
    )
    await act(async () => {
      await client.invalidateQueries({ queryKey: reviewQueries.own(7, reviewCustomer).queryKey })
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Отзыв изменился')
    expect(screen.getByRole('textbox')).toHaveValue('Мой черновик')
    await userEvent.click(screen.getByRole('button', { name: 'Отменить изменения' }))
    expect(
      within(screen.getByRole('region', { name: 'Ваш сохранённый отзыв' })).getByText(
        'Другая вкладка',
      ),
    ).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument())
  })
})
