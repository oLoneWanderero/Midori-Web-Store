import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routes } from '../app/router/routes'

const publicId = '30000000-0000-4000-8000-000000000001'

function renderRouter(router: ReturnType<typeof createMemoryRouter>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
}

describe('order creation confirmation page', () => {
  afterEach(() => vi.restoreAllMocks())

  it('shows confirmed success only with matching navigation state', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const router = createMemoryRouter(routes, { initialEntries: [{ pathname: `/order/${publicId}`, state: { confirmedOrder: { public_id: publicId } } }] })
    renderRouter(router)
    expect(await screen.findByRole('heading', { name: 'Заказ оформлен' })).toBeVisible()
    expect(screen.getByText('Оплатите его при получении.', { exact: false })).toBeVisible()
  })

  it('does not infer success from a manually entered address', async () => {
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    const router = createMemoryRouter(routes, { initialEntries: [`/order/${publicId}`] })
    renderRouter(router)
    expect(await screen.findByRole('heading', { name: 'Не удалось подтвердить заказ' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Заказ оформлен' })).not.toBeInTheDocument()
  })
})
