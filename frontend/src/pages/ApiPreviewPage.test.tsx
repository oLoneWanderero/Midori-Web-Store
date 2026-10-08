import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { ApiPreviewPage } from './ApiPreviewPage'

afterEach(() => vi.unstubAllGlobals())

it('distinguishes a running server from unavailable PostgreSQL and allows recovery', async () => {
  let ready = false
  const transport = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input).endsWith('/health/ready') && !ready) {
      return Response.json(
        { error: { code: 'UNAVAILABLE', message: 'Unavailable', details: {} } },
        { status: 503 },
      )
    }
    return Response.json({ status: 'ok' })
  })
  vi.stubGlobal('fetch', transport)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ApiPreviewPage />
    </QueryClientProvider>,
  )
  const server = within(screen.getByRole('region', { name: 'Сервер' }))
  const database = within(screen.getByRole('region', { name: 'База данных' }))
  expect(await server.findByText('Подключение работает.')).toBeVisible()
  expect(await database.findByText('Сервер отвечает, но база данных недоступна.')).toBeVisible()
  expect(transport).toHaveBeenCalledTimes(2)
  ready = true
  await userEvent.click(database.getByRole('button', { name: 'Повторить проверку' }))
  expect(await database.findByText('Подключение работает.')).toBeVisible()
  expect(database.queryByRole('alert')).not.toBeInTheDocument()
  expect(transport).toHaveBeenCalledTimes(3)
  client.clear()
})

it('shows safe connection guidance after a network failure', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockRejectedValue(new TypeError('private-network-detail')),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ApiPreviewPage />
    </QueryClientProvider>,
  )
  await waitFor(() => {
    expect(screen.getAllByText('Проверьте запуск backend и настройки адреса API.')).toHaveLength(2)
  })
  expect(screen.queryByText(/private-network-detail/)).not.toBeInTheDocument()
  client.clear()
})
