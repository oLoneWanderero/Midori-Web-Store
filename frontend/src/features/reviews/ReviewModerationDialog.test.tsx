import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentUserQueryKey } from '../../entities/user/model'
import { adminReviewFixture, reviewAdmin } from '../../test/reviews'
import { ReviewModerationDialog } from './ReviewModerationDialog'
import type { AdminReview } from '../../entities/review/model'
import { parseProductDetail, productDetailQuery } from '../../entities/product/detail'
import { fixtureProductDetail } from '../../shared/api/testing/products'

const hidden = {
  ...adminReviewFixture,
  is_hidden: true,
  hidden_reason: 'Причина',
  hidden_at: '2026-11-12T05:00:00Z',
  hidden_by: 3,
  version: 2,
}
function setup(review: AdminReview = adminReviewFixture) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 3 } },
  })
  client.setQueryData(currentUserQueryKey, reviewAdmin)
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <ReviewModerationDialog review={review} actor={reviewAdmin} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { client, onClose }
}
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
async function reason(value = 'Причина') {
  await userEvent.type(screen.getByRole('textbox', { name: 'Причина скрытия' }), value)
  await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
}

describe('administrator review commands', () => {
  it('counts reason length by Unicode code points and focuses an error without losing text', async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      Response.json(
        init?.method === 'POST' ? { ...hidden, hidden_reason: '🍵'.repeat(500) } : reviewAdmin,
      ),
    )
    const { onClose } = setup()
    const input = screen.getByRole('textbox', { name: 'Причина скрытия' })
    expect(input).not.toHaveAttribute('maxlength')
    fireEvent.change(input, { target: { value: '🍵'.repeat(501) } })
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    const error = await screen.findByText('Укажите причину длиной от 3 до 500 символов.')
    expect(input).toHaveValue('🍵'.repeat(501))
    expect(input).toHaveFocus()
    expect(input.getAttribute('aria-describedby')).toContain(error.id)
    expect(posts()).toHaveLength(0)
    fireEvent.change(input, { target: { value: '🍵'.repeat(500) } })
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(JSON.parse(posts()[0]![1]!.body as string)).toEqual({
      version: 1,
      reason: '🍵'.repeat(500),
    })
  })
  it('blocks restore, closing and repeated clicks until the refreshed data is ready', async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      Response.json(init?.method === 'POST' ? adminReviewFixture : reviewAdmin),
    )
    const { client, onClose } = setup(hidden)
    let release!: () => void
    const refreshing = new Promise<void>((resolve) => {
      release = resolve
    })
    const invalidate = vi
      .spyOn(client, 'invalidateQueries')
      .mockResolvedValueOnce(undefined)
      .mockReturnValueOnce(refreshing)
    await userEvent.click(screen.getByRole('button', { name: 'Восстановить' }))
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'Восстановить' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Восстановить' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(posts()).toHaveLength(1)
    await act(async () => release())
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
  beforeEach(() => {
    document.cookie = 'csrf_token=token; Path=/'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
        Response.json(init?.method === 'POST' ? hidden : reviewAdmin),
      ),
    )
  })
  afterEach(() => {
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.unstubAllGlobals()
  })
  it('requires a normalized reason and sends only a version and reason after checking the actor', async () => {
    const { onClose } = setup()
    expect(screen.getByRole('button', { name: 'Отмена' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(await screen.findByText('Укажите причину длиной от 3 до 500 символов.')).toBeVisible()
    expect(fetch).not.toHaveBeenCalled()
    await reason('  Причина  ')
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(posts()).toHaveLength(1)
    expect(JSON.parse(posts()[0]![1]!.body as string)).toEqual({ version: 1, reason: 'Причина' })
    expect(new Headers(posts()[0]![1]?.headers).get('X-CSRF-Token')).toBe('token')
  })
  it('restores a hidden review without requesting or sending a reason', async () => {
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      Response.json(init?.method === 'POST' ? { ...adminReviewFixture, version: 3 } : reviewAdmin),
    )
    const { onClose } = setup(hidden)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Восстановить' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(JSON.parse(posts()[0]![1]!.body as string)).toEqual({ version: 2 })
  })
  it('preserves a reason across a version conflict and requires an explicit retry with the fresh version', async () => {
    let count = 0
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST')
        return ++count === 1
          ? Response.json(
              { error: { code: 'REVIEW_VERSION_CONFLICT', message: 'internal' } },
              { status: 409 },
            )
          : Response.json({ ...hidden, version: 4 })
      return Response.json(
        String(input).endsWith('/admin/reviews/41')
          ? { ...adminReviewFixture, version: 3, comment: 'Новая версия' }
          : reviewAdmin,
      )
    })
    const { onClose } = setup()
    await reason()
    expect(await screen.findByRole('alert')).toHaveTextContent('Отзыв изменился')
    expect(posts()).toHaveLength(1)
    expect(screen.getByRole('textbox')).toHaveValue('Причина')
    expect(screen.getByRole('button', { name: 'Скрыть' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Проверить состояние отзыва' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Скрыть' })).toBeEnabled())
    expect(screen.getByText('Новая версия')).toBeVisible()
    expect(posts()).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(JSON.parse(posts()[1]![1]!.body as string)).toEqual({ version: 3, reason: 'Причина' })
  })
  it('reconciles a lost response by GET and never repeats the successful hide', async () => {
    let hiddenOnServer = false
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'POST') {
        hiddenOnServer = true
        throw new TypeError('Response lost after commit')
      }
      return Response.json(String(input).endsWith('/admin/reviews/41') ? hidden : reviewAdmin)
    })
    const { client, onClose } = setup()
    const detail = {
      ...productDetailQuery('7'),
      queryFn: async () =>
        parseProductDetail({
          ...fixtureProductDetail('7'),
          rating_average: hiddenOnServer ? null : 5,
          rating_count: hiddenOnServer ? 0 : 1,
        }),
    }
    await client.fetchQuery(detail)
    await reason()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось подтвердить результат')
    expect(posts()).toHaveLength(1)
    await waitFor(() =>
      expect(client.getQueryData(detail.queryKey)).toMatchObject({
        rating_average: null,
        rating_count: 0,
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Проверить состояние отзыва' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(posts()).toHaveLength(1)
  })
  it('blocks repeated clicks while a command is pending', async () => {
    let resolve!: (value: Response) => void
    vi.mocked(fetch).mockImplementation(async (_input, init) =>
      init?.method === 'POST'
        ? new Promise<Response>((value) => {
            resolve = value
          })
        : Response.json(reviewAdmin),
    )
    const { onClose } = setup()
    await reason()
    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Скрыть' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(posts()).toHaveLength(1)
    await act(async () => resolve(Response.json(hidden)))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
  it('does not send a command as another administrator after an account change', async () => {
    vi.mocked(fetch).mockResolvedValue(Response.json({ ...reviewAdmin, id: 9 }))
    const { client } = setup()
    await reason()
    await waitFor(() => expect(client.getQueryData(currentUserQueryKey)).toMatchObject({ id: 9 }))
    expect(posts()).toHaveLength(0)
    expect(client.getQueryData(currentUserQueryKey)).toMatchObject({ id: 9 })
  })
  it('keeps an unavailable session check distinct from an unknown write result', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('offline'))
    setup()
    await reason()
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось выполнить действие')
    expect(posts()).toHaveLength(0)
    expect(
      screen.queryByRole('button', { name: 'Проверить состояние отзыва' }),
    ).not.toBeInTheDocument()
  })
})
