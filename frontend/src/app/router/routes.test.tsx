import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { AppProviders } from '../providers/AppProviders'
import { routes } from './routes'

describe('application routes', () => {
  it('opens the home page', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/'] })
    render(<AppProviders><RouterProvider router={router} /></AppProviders>)
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Новые вкусы.')
  })

  it('shows 404 and returns home through client navigation', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/missing/nested'] })
    render(<AppProviders><RouterProvider router={router} /></AppProviders>)
    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeVisible()
    await userEvent.click(screen.getByRole('link', { name: 'На главную' }))
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Новые вкусы.')
    expect(router.state.location.pathname).toBe('/')
  })

  it('contains unexpected rendering errors without exposing their details', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    function BrokenPage(): never { throw new Error('private internal detail') }
    const root = routes[0]
    if (!root) throw new Error('Root route missing')
    const router = createMemoryRouter([{ errorElement: root.errorElement, children: [{ path: '/', element: <BrokenPage /> }] }])
    render(<AppProviders><RouterProvider router={router} /></AppProviders>)
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось открыть страницу')
    expect(screen.queryByText('private internal detail')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'На главную' })).toHaveAttribute('href', '/')
  })
})
