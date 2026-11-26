import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createQueryClient } from '../src/app/providers/query-client'
import { api } from '../src/shared/api'
import { productsQuery } from '../src/entities/product/catalog'
import { productDetailQuery } from '../src/entities/product/detail'
import { categoriesQuery } from '../src/entities/category/api'
import { addCartItem, cartQuery } from '../src/entities/cart/model'
import { currentUserQuery, getCurrentUser, updateCurrentUser } from '../src/entities/user/model'
import { login, logout, register } from '../src/features/auth/model'
import {
  applyAuthenticatedSession,
  beginSessionTransition,
  clearAuthenticatedSession,
} from '../src/features/auth/session-cache'
import { createOrder, ensureOrderAttempt, previewCheckout } from '../src/features/checkout/model'
import { getPublicOrder } from '../src/entities/order/model'
import { accountOrdersQuery, cancelAccountOrder } from '../src/entities/order/account'
import { staffOrdersQuery, runStaffOrderCommand } from '../src/entities/order/staff'
import {
  staffInventoryDetailQuery,
  receiveStock,
  staffStockMovementsQuery,
  writeOffStock,
} from '../src/entities/inventory/staff'
import {
  adminCategoriesQuery,
  saveAdminCategory,
  changeAdminCategoryState,
  saveStaffBrand,
} from '../src/entities/admin/catalog'
import {
  adminUsersQuery,
  changeAdminUserBlock,
  changeAdminUserRole,
} from '../src/entities/admin/users'
import {
  changeStaffProductStatus,
  saveStaffProduct,
  staffProductQuery,
} from '../src/entities/product/staff'
import { MutationObserver, QueryObserver } from '@tanstack/react-query'
import type { ProductDetail } from '../src/entities/product/detail'
import type { ProductPage } from '../src/entities/product/catalog'
import { reviewApi } from '../src/entities/review/api'
import type { OwnReview } from '../src/entities/review/model'
import { reviewQueries, reviewMutations } from '../src/entities/review/queries'
import { productReviewsKey } from '../src/entities/review/queries'
import { ProductReviews } from '../src/features/reviews/ProductReviews'
import { LoginPage } from '../src/pages/LoginPage'
import { ProductPage as ProductDetailPage } from '../src/pages/ProductPage'
import { confirmEmail } from '../src/features/auth/email-actions'
import { routes } from '../src/app/router/routes'

const nativeFetch = globalThis.fetch
const origin = import.meta.env.VITE_INTEGRATION_ORIGIN
const baseUrl = import.meta.env.VITE_API_BASE_URL
const password = 'ReviewPass123!'
const csrfCookieName = import.meta.env.VITE_CSRF_COOKIE_NAME || 'csrf_token'
const guestCookieName = import.meta.env.VITE_INTEGRATION_GUEST_COOKIE_NAME
const sessionCookieName = import.meta.env.VITE_INTEGRATION_SESSION_COOKIE_NAME
type Browser = Map<string, string>
let browser: Browser
let queryClient: ReturnType<typeof createQueryClient>

function activate(cookies: Browser) {
  browser = cookies
  document.cookie = `${csrfCookieName}=; Max-Age=0; Path=/`
  const csrf = browser.get(csrfCookieName)
  if (csrf) document.cookie = `${csrfCookieName}=${csrf}; Path=/`
}

beforeEach(() => {
  if (
    !origin ||
    !guestCookieName ||
    !sessionCookieName ||
    !/^http:\/\/(?:localhost|127\.0\.0\.1):\d+\/api\/v1$/.test(baseUrl ?? '')
  )
    throw new Error('Run through backend/scripts/integration_review.py with a disposable database')
  activate(new Map())
  queryClient = createQueryClient()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      headers.set('Origin', origin)
      if (browser.size)
        headers.set('Cookie', [...browser].map(([key, value]) => `${key}=${value}`).join('; '))
      const response = await nativeFetch(input, { ...init, headers })
      for (const cookie of response.headers.getSetCookie()) {
        const first = cookie.split(';')[0]!
        const separator = first.indexOf('=')
        const name = first.slice(0, separator)
        const value = first.slice(separator + 1)
        if (/max-age=0/i.test(cookie)) browser.delete(name)
        else browser.set(name, value)
      }
      activate(browser)
      return response
    }),
  )
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  vi.unstubAllGlobals()
})

async function signIn(role: 'customer' | 'staff' | 'admin') {
  return login({ email: `${role}@review.example.com`, password })
}

async function checkReviewState(root: HTMLElement = document.body) {
  const button = within(root).getByRole('button', { name: 'Проверить состояние отзыва' })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

async function selectProduct() {
  const page = await queryClient.fetchQuery(productsQuery('page=1&page_size=12', 1, 12))
  const product = page.items.find((item) => item.available)
  expect(product).toBeDefined()
  return queryClient.fetchQuery(productDetailQuery(product!.slug))
}

async function registrationToken(email: string) {
  const mailbox = process.env.MIDORI_INTEGRATION_MAILBOX
  if (!mailbox) throw new Error('Disposable test mailbox is not configured')
  return vi.waitFor(async () => {
    for (const file of await readdir(mailbox)) {
      const message = JSON.parse(await readFile(join(mailbox, file), 'utf8')) as {
        to: string
        text: string
      }
      const token = message.text.match(/#token=([A-Za-z0-9_-]{43})/)?.[1]
      if (message.to === email && token) return token
    }
    throw new Error('Verification email has not arrived in the disposable mailbox')
  })
}

it('matches the home selection to the ranked catalog and replaces fourth place after a review edit', async () => {
  const [first, second] = await Promise.all([
    queryClient.fetchQuery(productsQuery('sort=name_asc', 1, 12)),
    queryClient.fetchQuery(productsQuery('sort=name_asc', 2, 12)),
  ])
  expect(first.items).toHaveLength(12)
  const outsideFirstPage = second.items[0]
  const [fourth, fifth] = first.items.slice(2, 4).sort((a, b) => a.id - b.id)
  if (!outsideFirstPage || !fourth || !fifth) throw new Error('Two catalog pages are required')
  expect(first.items.map((item) => item.id)).not.toContain(outsideFirstPage.id)
  const leaders = [outsideFirstPage, ...first.items.slice(0, 2)].sort((a, b) => a.id - b.id)
  const initialOrder = [...leaders, fourth, fifth]
  const initialPaths = initialOrder.map((item) => `/products/${item.id}`)
  const linksIn = (scope: HTMLElement) =>
    within(scope)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'))
  const homeSection = () => screen.getByRole('region', { name: 'Товары с высоким рейтингом' })

  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const ranked = productsQuery('sort=rating_desc', 1, 12)
  // An ordinary remount must not mask a missing refresh after saving the review.
  queryClient.setQueryDefaults(ranked.queryKey, { staleTime: Infinity })
  const created: number[] = []
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  try {
    const router = createMemoryRouter(routes, { initialEntries: ['/'] })
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
    await waitFor(() => {
      expect(queryClient.getQueryState(ranked.queryKey)?.status).toBe('success')
      expect(
        screen.queryByRole('heading', { name: 'Товары с высоким рейтингом' }),
      ).not.toBeInTheDocument()
      expect(
        screen.queryByRole('region', { name: 'Товары с высоким рейтингом' }),
      ).not.toBeInTheDocument()
    })
    for (const [index, item] of initialOrder.entries()) {
      await act(async () => {
        const create = reviewMutations(queryClient).create(item.id)
        await new MutationObserver(queryClient, create).mutate({
          rating: index < leaders.length ? 5 : 3,
        })
        created.push(item.id)
      })
      await waitFor(() =>
        expect(linksIn(homeSection())).toEqual(initialPaths.slice(0, Math.min(index + 1, 4))),
      )
    }

    const homePaths = linksIn(homeSection())
    fireEvent.click(screen.getByRole('link', { name: 'Перейти в каталог' }))
    fireEvent.change(await screen.findByRole('combobox', { name: 'Сортировка' }), {
      target: { value: 'rating_desc' },
    })
    const catalogList = () => screen.getByRole('list', { name: 'Результаты поиска' })
    await waitFor(() => {
      const catalogPaths = linksIn(catalogList())
      expect(catalogPaths.slice(0, 4)).toEqual(homePaths)
      expect(catalogPaths[4]).toBe(`/products/${fifth.id}`)
    })
    fireEvent.click(
      within(catalogList()).getByRole('link', { name: `Открыть товар «${fifth.name}»` }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
    fireEvent.click(screen.getByRole('radio', { name: '4 из 5' }))
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
    await screen.findByText('Отзыв сохранён.')
    expect(await reviewApi.getOwnReview(fifth.id)).toMatchObject({ rating: 4, version: 2 })

    fireEvent.click(screen.getByRole('link', { name: 'Midori — на главную' }))
    await waitFor(() =>
      expect(linksIn(homeSection())).toEqual([
        ...initialPaths.slice(0, 3),
        `/products/${fifth.id}`,
      ]),
    )
    expect(router.state.location.pathname).toBe('/')
  } finally {
    cleanup()
    scroll.mockRestore()
    for (const id of created) {
      const review = await reviewApi.getOwnReview(id)
      if (review) await reviewApi.deleteReview(review.id, review.version)
    }
  }
})

it('refreshes active details and inactive rating catalogs after all five review commands', async () => {
  const page = await queryClient.fetchQuery(productsQuery('', 1, 12))
  const [anchor, target] = [...page.items].sort((left, right) => left.id - right.id)
  if (!anchor || !target) throw new Error('Two test products are required')
  await signIn('customer')
  const mutations = reviewMutations(queryClient)
  const detail = productDetailQuery(String(target.id))
  const filtered = productsQuery('rating_min=4.5&sort=rating_desc', 1, 12)
  const ascending = productsQuery('sort=rating_asc', 1, 12)
  let unsubscribe: () => void = () => undefined
  const expectRating = (average: number | null, filteredIds: number[], first: number) => {
    expect(queryClient.getQueryData<ProductDetail>(detail.queryKey)).toMatchObject({
      rating_average: average,
      rating_count: average === null ? 0 : 1,
    })
    const result = queryClient.getQueryData<ProductPage>(filtered.queryKey)!
    expect(result.total).toBe(filteredIds.length)
    expect(result.items.map((item) => item.id)).toEqual(filteredIds)
    expect(queryClient.getQueryData<ProductPage>(ascending.queryKey)?.items[0]?.id).toBe(first)
  }
  try {
    await reviewApi.createReview(anchor.id, { rating: 5 })
    await Promise.all([
      queryClient.fetchQuery({ ...detail, staleTime: Infinity }),
      queryClient.fetchQuery({ ...filtered, staleTime: Infinity }),
      queryClient.fetchQuery({ ...ascending, staleTime: Infinity }),
    ])
    const observer = new QueryObserver(queryClient, { ...detail, staleTime: Infinity })
    unsubscribe = observer.subscribe(() => undefined)
    expectRating(null, [anchor.id], anchor.id)
    const created = await new MutationObserver(queryClient, mutations.create(target.id)).mutate({
      rating: 4,
    })
    expectRating(4, [anchor.id], target.id)
    const updated = await new MutationObserver(queryClient, mutations.update(created.id)).mutate({
      rating: 5,
      version: created.version,
    })
    expectRating(5, [anchor.id, target.id], anchor.id)
    await new MutationObserver(queryClient, mutations.delete(updated.id)).mutate(updated.version)
    expectRating(null, [anchor.id], anchor.id)
    const replacement = await new MutationObserver(queryClient, mutations.create(target.id)).mutate(
      { rating: 5 },
    )
    expectRating(5, [anchor.id, target.id], anchor.id)
    await logout()
    await signIn('admin')
    const hidden = await new MutationObserver(queryClient, mutations.hide(replacement.id)).mutate({
      version: replacement.version,
      reason: 'Проверка обновления рейтинга',
    })
    expectRating(null, [anchor.id], anchor.id)
    await new MutationObserver(queryClient, mutations.restore(hidden.id)).mutate({
      version: hidden.version,
    })
    expectRating(5, [anchor.id, target.id], anchor.id)
  } finally {
    unsubscribe()
    await logout()
    await signIn('customer')
    for (const product of [anchor, target]) {
      const review = await reviewApi.getOwnReview(product.id)
      if (review) await reviewApi.deleteReview(review.id, review.version)
    }
  }
})

it('recovers from a last catalog page emptied by deleting a qualifying rating', async () => {
  const pages = await Promise.all([
    queryClient.fetchQuery(productsQuery('', 1, 12)),
    queryClient.fetchQuery(productsQuery('', 2, 12)),
  ])
  const products = pages
    .flatMap((page) => page.items)
    .slice(0, 13)
    .sort((left, right) => left.id - right.id)
  expect(products).toHaveLength(13)
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created: OwnReview[] = []
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  let removedId: number | undefined
  try {
    for (const product of products)
      created.push(await reviewApi.createReview(product.id, { rating: 4 }))
    const router = createMemoryRouter(routes, {
      initialEntries: ['/catalog?rating_min=4&sort=rating_desc&page=2'],
    })
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
    await screen.findByText('Найдено: 13')
    const last = products.at(-1)!
    expect(await screen.findByRole('link', { name: `Открыть товар «${last.name}»` })).toBeVisible()
    const review = created.at(-1)!
    await act(async () => {
      await new MutationObserver(
        queryClient,
        reviewMutations(queryClient).delete(review.id),
      ).mutate(review.version)
      removedId = review.id
    })
    expect(await screen.findByRole('heading', { name: 'Такой страницы нет' })).toBeVisible()
    expect(screen.getByText('Найдено: 12')).toBeVisible()
    expect(screen.queryByRole('list', { name: 'Результаты поиска' })).not.toBeInTheDocument()
    expect(router.state.location.search).toContain('page=2')
    fireEvent.click(screen.getByRole('link', { name: 'На первую страницу' }))
    await screen.findByRole('list', { name: 'Результаты поиска' })
    expect(
      within(screen.getByRole('list', { name: 'Результаты поиска' })).getAllByRole('link'),
    ).toHaveLength(12)
    expect(router.state.location.search).toBe('?rating_min=4&sort=rating_desc')
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('4')
    expect(screen.getByLabelText('Сортировка')).toHaveValue('rating_desc')
  } finally {
    cleanup()
    scroll.mockRestore()
    for (const review of created)
      if (review.id !== removedId) await reviewApi.deleteReview(review.id, review.version)
  }
})

it('restores rating URLs, paginated history and search with the real API', async () => {
  const pages = await Promise.all([
    queryClient.fetchQuery(productsQuery('', 1, 12)),
    queryClient.fetchQuery(productsQuery('', 2, 12)),
  ])
  const rated = pages.flatMap((page) => page.items).slice(0, 14)
  expect(rated).toHaveLength(14)
  const ordered = [...rated].sort((a, b) => a.id - b.id)
  await signIn('customer')
  const created: OwnReview[] = []
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  const mount = (path: string) => {
    const router = createMemoryRouter(routes, { initialEntries: [path] })
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
    return router
  }
  const shown = async (ids: number[]) => {
    await screen.findByLabelText('Минимальный рейтинг')
    await waitFor(() => {
      const links = within(screen.getByRole('list', { name: 'Результаты поиска' })).getAllByRole(
        'link',
      )
      expect(links.map((link) => Number(link.getAttribute('href')!.split('/').at(-1)))).toEqual(ids)
    })
  }
  try {
    for (const product of rated)
      created.push(await reviewApi.createReview(product.id, { rating: 4 }))
    queryClient.clear()
    let router = mount('/catalog?rating_min=4.0&sort=rating_desc&page=2')
    const second = ordered.slice(12).map((item) => item.id)
    const first = ordered.slice(0, 12).map((item) => item.id)
    await shown(second)
    await waitFor(() =>
      expect(router.state.location.search).toBe('?rating_min=4&sort=rating_desc&page=2'),
    )
    expect(screen.getByText('Найдено: 14')).toBeVisible()
    expect(screen.getByLabelText('Минимальный рейтинг')).toHaveValue('4')
    const saved = router.state.location.pathname + router.state.location.search
    cleanup()
    queryClient.clear()
    router = mount(saved)
    await shown(second)
    fireEvent.click(screen.getByRole('link', { name: 'Предыдущая страница' }))
    await shown(first)
    expect(new URLSearchParams(router.state.location.search).has('page')).toBe(false)
    await act(async () => {
      await router.navigate(-1)
    })
    await shown(second)
    fireEvent.change(screen.getByLabelText('Минимальный рейтинг'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await screen.findByRole('heading', { name: 'Ничего не найдено' })
    expect(router.state.location.search).toBe('?rating_min=5&sort=rating_desc')
    await act(async () => {
      await router.navigate(-1)
    })
    await shown(second)
    fireEvent.change(screen.getByLabelText('Сортировка'), { target: { value: 'rating_asc' } })
    await shown(first)
    expect(router.state.location.search).toBe('?rating_min=4&sort=rating_asc')
    await act(async () => {
      await router.navigate(-1)
    })
    await shown(second)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: rated[0]!.name } })
    fireEvent.submit(screen.getByRole('search', { name: 'Поиск по товарам' }))
    await screen.findByText('Найдено: 1')
    const search = new URLSearchParams(router.state.location.search)
    expect(search.get('q')).toBe(rated[0]!.name)
    expect(search.get('rating_min')).toBe('4')
    expect(search.get('sort')).toBe('rating_desc')
    expect(search.has('page')).toBe(false)
  } finally {
    cleanup()
    scroll.mockRestore()
    for (const review of created) await reviewApi.deleteReview(review.id, review.version)
  }
})

it('filters and sorts the real catalog through the new rating controls', async () => {
  const page = await queryClient.fetchQuery(productsQuery('page=1&page_size=12', 1, 12))
  const lower = page.items[0]!
  const higher = page.items[1]!
  await signIn('customer')
  const created: OwnReview[] = []
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  try {
    created.push(await reviewApi.createReview(lower.id, { rating: 4 }))
    created.push(await reviewApi.createReview(higher.id, { rating: 5 }))
    queryClient.clear()
    const router = createMemoryRouter(routes, { initialEntries: ['/catalog'] })
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
    const minimum = await screen.findByRole('combobox', { name: 'Минимальный рейтинг' })
    fireEvent.change(minimum, { target: { value: '4.5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await screen.findByText('Найдено: 1')
    expect(
      within(screen.getByRole('list', { name: 'Результаты поиска' })).getAllByRole('link'),
    ).toHaveLength(1)
    expect(screen.getByRole('link', { name: `Открыть товар «${higher.name}»` })).toBeVisible()
    expect(
      screen.queryByRole('link', { name: `Открыть товар «${lower.name}»` }),
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить фильтры' }))
    await screen.findByText(`Найдено: ${page.total}`)
    for (const [sort, first, second] of [
      ['rating_desc', higher, lower],
      ['rating_asc', lower, higher],
    ] as const) {
      fireEvent.change(screen.getByLabelText('Сортировка'), { target: { value: sort } })
      await vi.waitFor(() => {
        const links = within(screen.getByRole('list', { name: 'Результаты поиска' })).getAllByRole(
          'link',
        )
        expect(links[0]).toHaveAccessibleName(`Открыть товар «${first.name}»`)
        expect(links[1]).toHaveAccessibleName(`Открыть товар «${second.name}»`)
      })
    }
  } finally {
    cleanup()
    scroll.mockRestore()
    for (const review of created) await reviewApi.deleteReview(review.id, review.version)
  }
})

it('shows the real server rating on a catalog link and the product page', async () => {
  const product = await selectProduct()
  await signIn('customer')
  const review = await reviewApi.createReview(product.id, { rating: 4 })
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
  try {
    queryClient.clear()
    const router = createMemoryRouter(routes, { initialEntries: ['/catalog'] })
    render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
    const link = await screen.findByRole('link', { name: `Открыть товар «${product.name}»` })
    expect(link).toHaveAccessibleDescription('Средняя оценка 4,0 из 5. 1 оценка.')
    fireEvent.click(link)
    const summary = await screen.findByRole('region', { name: product.name })
    expect(
      within(summary).getByRole('img', { name: 'Средняя оценка 4,0 из 5. 1 оценка.' }),
    ).toBeVisible()
  } finally {
    cleanup()
    scroll.mockRestore()
    await reviewApi.deleteReview(review.id, review.version)
  }
})

it('parses the real catalog and detail ratings as numbers and retains the unrated pair', async () => {
  const product = await selectProduct()
  async function readRating(average: number | null, count: number) {
    const detail = await queryClient.fetchQuery({
      ...productDetailQuery(String(product.id)),
      staleTime: 0,
    })
    const page = await queryClient.fetchQuery({
      ...productsQuery('page=1&page_size=12', 1, 12),
      staleTime: 0,
    })
    const expected = { rating_average: average, rating_count: count }
    expect(detail).toMatchObject(expected)
    expect(page.items.find((item) => item.id === product.id)).toMatchObject(expected)
    expect(typeof detail.sku.price).toBe('string')
  }
  await readRating(null, 0)
  await signIn('customer')
  const created = await reviewApi.createReview(product.id, { rating: 4 })
  try {
    await readRating(4, 1)
    const updated = await reviewApi.updateReview(created.id, { version: 1, rating: 5 })
    expect(updated.version).toBe(2)
    await readRating(5, 1)
  } finally {
    const own = await reviewApi.getOwnReview(product.id)
    if (own) await reviewApi.deleteReview(own.id, own.version)
  }
  await readRating(null, 0)
})

it('uses the manual review client and query options with real versioned CRUD and moderation', async () => {
  const product = await selectProduct()
  const original = await queryClient.fetchQuery(reviewQueries.product(product.id))
  await expect(reviewApi.getOwnReview(product.id)).rejects.toMatchObject({ status: 401 })
  const customer = await signIn('customer')
  expect(await queryClient.fetchQuery(reviewQueries.own(product.id, customer.user))).toBeNull()
  const mutations = reviewMutations(queryClient)
  const created = await new MutationObserver(queryClient, mutations.create(product.id)).mutate({
    rating: 5,
    comment: '  Чай\r\n🍵  ',
  })
  expect(created).toMatchObject({ product_id: product.id, version: 1, comment: 'Чай\n🍵' })
  expect((await queryClient.fetchQuery(reviewQueries.product(product.id))).total).toBe(
    original.total + 1,
  )
  await expect(reviewApi.createReview(product.id, { rating: 5 })).rejects.toMatchObject({
    code: 'REVIEW_ALREADY_EXISTS',
  })
  const edited = await new MutationObserver(queryClient, mutations.update(created.id)).mutate({
    version: 1,
    rating: 4,
  })
  expect(edited).toMatchObject({ version: 2, comment: null })
  await logout()
  await signIn('staff')
  await expect(
    reviewApi.hideReview(created.id, { version: 2, reason: 'Причина' }),
  ).rejects.toMatchObject({ status: 403 })
  await logout()
  const admin = await signIn('admin')
  const hidden = await new MutationObserver(queryClient, mutations.hide(created.id)).mutate({
    version: 2,
    reason: 'Причина',
  })
  expect(hidden).toMatchObject({ version: 3, hidden_by: admin.user.id, is_hidden: true })
  expect((await queryClient.fetchQuery(reviewQueries.adminDetail(created.id, admin.user))).id).toBe(
    created.id,
  )
  const filtered = await queryClient.fetchQuery(
    reviewQueries.adminList(admin.user, { productId: product.id, isHidden: true }),
  )
  expect(filtered.items.map((item) => item.id)).toContain(created.id)
  expect(
    (await reviewApi.listAdminReviews({ productId: product.id, isHidden: false })).items.map(
      (item) => item.id,
    ),
  ).not.toContain(created.id)
  await logout()
  await signIn('customer')
  const own = await queryClient.fetchQuery(reviewQueries.own(product.id, customer.user))
  expect(own).toMatchObject({ id: created.id, version: 3, hidden_reason: 'Причина' })
  expect(
    await new MutationObserver(queryClient, mutations.update(created.id)).mutate({
      version: 3,
      rating: 3,
      comment: '<b>Обычный текст</b>',
    }),
  ).toMatchObject({ version: 4, is_hidden: true })
  await expect(reviewApi.updateReview(created.id, { version: 3, rating: 2 })).rejects.toMatchObject(
    { code: 'REVIEW_VERSION_CONFLICT' },
  )
  await logout()
  await signIn('admin')
  expect(
    await new MutationObserver(queryClient, mutations.restore(created.id)).mutate({ version: 4 }),
  ).toMatchObject({ version: 5, is_hidden: false, hidden_by: null })
  await logout()
  await signIn('customer')
  await new MutationObserver(queryClient, mutations.delete(created.id)).mutate(5)
  expect(await reviewApi.getOwnReview(product.id)).toBeNull()
  const replacement = await reviewApi.createReview(product.id, { rating: 5 })
  expect(replacement.id).not.toBe(created.id)
  await expect(reviewApi.deleteReview(created.id, 5)).rejects.toMatchObject({
    code: 'REVIEW_NOT_FOUND',
  })
  expect((await reviewApi.getOwnReview(product.id))?.id).toBe(replacement.id)
  await reviewApi.deleteReview(replacement.id, replacement.version)
})

it('renders public reviews from the real API and respects administrator hiding/restoring', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  const comment = '<b>Обычный текст</b> 🍵'
  const created = await reviewApi.createReview(product.id, { rating: 5, comment })
  const view = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(MemoryRouter, {}, createElement(ProductReviews, { productId: product.id })),
    ),
  )
  expect(await screen.findByText(comment)).toBeDefined()
  expect(screen.getByRole('article', { name: customer.user.name })).toBeDefined()
  expect(screen.getByRole('img', { name: 'Оценка: 5 из 5' })).toBeDefined()
  expect(view.container.querySelector('.review-card b')).toBeNull()
  await logout()
  await signIn('admin')
  await act(async () => {
    await reviewApi.hideReview(created.id, { version: 1, reason: 'Проверка скрытия' })
    await queryClient.invalidateQueries({ queryKey: productReviewsKey(product.id) })
  })
  expect(await screen.findByRole('heading', { name: 'Отзывов пока нет' })).toBeDefined()
  expect(screen.queryByText(comment)).toBeNull()
  expect(screen.queryByText('Проверка скрытия')).toBeNull()
  await act(async () => {
    await reviewApi.restoreReview(created.id, { version: 2 })
    await queryClient.invalidateQueries({ queryKey: productReviewsKey(product.id) })
  })
  expect(await screen.findByText(comment)).toBeDefined()
  view.unmount()
  await logout()
  await signIn('customer')
  await reviewApi.deleteReview(created.id, 3)
})

it('returns from real login to the product and previews a validated review without publishing it', async () => {
  const product = await selectProduct()
  const returnTo = `/products/${product.slug}?reviews_page=2#product-reviews-title`
  const catalogUrl = '/catalog?rating_min=4.5&sort=rating_desc&page=2'
  const router = createMemoryRouter(
    [
      {
        path: '/products/:productSlug',
        element: createElement(ProductDetailPage),
      },
      { path: '/login', element: createElement(LoginPage) },
    ],
    {
      initialEntries: [
        {
          pathname: `/products/${product.slug}`,
          search: '?reviews_page=2',
          hash: '#product-reviews-title',
          state: { catalogUrl },
        },
      ],
    },
  )
  const view = render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(RouterProvider, { router }),
    ),
  )
  fireEvent.click(await screen.findByRole('link', { name: 'Войти для отзыва' }))
  await screen.findByRole('heading', { level: 1, name: 'Вход' })
  fireEvent.change(screen.getByLabelText('Электронная почта'), {
    target: { value: 'customer@review.example.com' },
  })
  fireEvent.change(screen.getByLabelText('Пароль', { exact: true }), {
    target: { value: password },
  })
  fireEvent.submit(screen.getByRole('button', { name: 'Войти' }).closest('form')!)
  fireEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
  expect(
    `${router.state.location.pathname}${router.state.location.search}${router.state.location.hash}`,
  ).toBe(returnTo)
  expect(screen.getByRole('link', { name: '← К результатам' })).toHaveAttribute('href', catalogUrl)
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: '  🍵\nОбычный текст  ' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
  await screen.findByRole('heading', { name: 'Предпросмотр отзыва' })
  expect(view.container.querySelector('.review-form__text')?.textContent).toBe('🍵\nОбычный текст')
  expect(await reviewApi.getOwnReview(product.id)).toBeNull()
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(
        ([url, init]) =>
          String(url).endsWith(`/products/${product.id}/reviews`) && init?.method === 'POST',
      ),
  ).toBe(false)
})

it('shows the separate own review and moderates it through the real administrator screens', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created = await reviewApi.createReview(product.id, { rating: 4, comment: 'Для модерации' })
  function mount(path: string) {
    const router = createMemoryRouter(routes, { initialEntries: [path] })
    return render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, { router }),
      ),
    )
  }
  async function switchUser(role: 'customer' | 'admin') {
    await logout()
    const session = await signIn(role)
    applyAuthenticatedSession(queryClient, session.user, session.cart)
  }
  let view = mount(`/products/${product.slug}?reviews_page=2`)
  const own = await screen.findByRole('region', { name: 'Ваш сохранённый отзыв' })
  fireEvent.click(within(own).getByRole('button', { name: 'Изменить отзыв' }))
  expect(await screen.findByRole('radio', { name: '4 из 5' })).toBeChecked()
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue('Для модерации')
  view.unmount()

  await switchUser('admin')
  view = mount(`/admin/reviews?product_id=${product.id}`)
  const list = await screen.findByRole('region', { name: 'Отзывы для модерации' })
  fireEvent.click(within(list).getByRole('button', { name: 'Скрыть отзыв' }))
  let dialog = await screen.findByRole('dialog', { name: 'Скрыть отзыв?' })
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Причина скрытия' }), {
    target: { value: 'Проверка модерации' },
  })
  fireEvent.submit(within(dialog).getByRole('button', { name: 'Скрыть' }).closest('form')!)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(await screen.findByText('Проверка модерации')).toBeInTheDocument()
  view.unmount()

  await switchUser('customer')
  view = mount(`/products/${product.slug}`)
  const hiddenOwn = await screen.findByRole('region', { name: 'Ваш сохранённый отзыв' })
  expect(within(hiddenOwn).getByText('Проверка модерации')).toBeInTheDocument()
  expect(within(hiddenOwn).queryByRole('button', { name: 'Восстановить отзыв' })).toBeNull()
  fireEvent.click(within(hiddenOwn).getByRole('button', { name: 'Изменить отзыв' }))
  expect(await screen.findByRole('radio', { name: '4 из 5' })).toBeChecked()
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue('Для модерации')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({ is_hidden: true, version: 2 })
  view.unmount()

  await switchUser('admin')
  view = mount(`/admin/reviews?product_id=${product.id}&is_hidden=true`)
  fireEvent.click(await screen.findByRole('button', { name: 'Восстановить отзыв' }))
  dialog = await screen.findByRole('dialog', { name: 'Восстановить отзыв?' })
  expect(within(dialog).queryByRole('textbox')).toBeNull()
  fireEvent.submit(within(dialog).getByRole('button', { name: 'Восстановить' }).closest('form')!)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await screen.findByRole('heading', { name: 'Отзывы не найдены' })
  view.unmount()
  await switchUser('customer')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({ is_hidden: false, version: 3 })
  await reviewApi.deleteReview(created.id, 3)
})

it('publishes, reconciles a lost reply, edits a hidden review and deletes it through real screens', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const liveFetch = fetch
  let loseCreationReply = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await liveFetch(input, init)
      if (
        loseCreationReply &&
        init?.method === 'POST' &&
        String(input).endsWith(`/products/${product.id}/reviews`)
      ) {
        loseCreationReply = false
        throw new TypeError('Simulated response loss after real commit')
      }
      return response
    }),
  )
  function mount() {
    return render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(RouterProvider, {
          router: createMemoryRouter(routes, { initialEntries: [`/products/${product.slug}`] }),
        }),
      ),
    )
  }
  let view = mount()
  fireEvent.click(await screen.findByRole('radio', { name: '5 из 5' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: '  <b>Чай</b>\n🍵  ' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
  await screen.findByText(/Не удалось подтвердить результат/)
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue('  <b>Чай</b>\n🍵  ')
  await checkReviewState()
  await screen.findByText('Отзыв уже сохранён на сервере.')
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && String(url).endsWith(`/products/${product.id}/reviews`),
      ),
  ).toHaveLength(1)
  const created = (await reviewApi.getOwnReview(product.id))!
  expect(created).toMatchObject({ rating: 5, comment: '<b>Чай</b>\n🍵', version: 1 })
  expect(
    await screen.findByRole('img', { name: 'Средняя оценка 5,0 из 5. 1 оценка.' }),
  ).toBeVisible()
  const own = screen.getByRole('region', { name: 'Ваш сохранённый отзыв' })
  expect(own.querySelector('.review-card__comment')?.textContent).toBe('<b>Чай</b>\n🍵')
  expect(view.container.querySelector('.review-card b')).toBeNull()
  const reviewHeadingIds = Array.from(view.container.querySelectorAll('.review-card h3')).map(
    (heading) => heading.id,
  )
  expect(new Set(reviewHeadingIds).size).toBe(reviewHeadingIds.length)
  view.unmount()
  queryClient.clear()
  view = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: 'После повторного открытия' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  await screen.findByText('Отзыв сохранён.')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({
    id: created.id,
    version: 2,
    comment: 'После повторного открытия',
  })
  view.unmount()

  await logout()
  await signIn('admin')
  await reviewApi.hideReview(created.id, { version: 2, reason: 'Проверка причины' })
  await logout()
  const signedIn = await signIn('customer')
  applyAuthenticatedSession(queryClient, signedIn.user, signedIn.cart)
  view = mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  expect(screen.getByText(/Изменение оценки или текста не отменяет скрытие/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: '3 из 5' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: 'Правка скрытого отзыва' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  await screen.findByText('Отзыв сохранён.')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({
    version: 4,
    rating: 3,
    is_hidden: true,
    hidden_reason: 'Проверка причины',
  })
  expect((await reviewApi.listProductReviews(product.id)).total).toBe(0)
  expect(screen.getByText('Нет оценок')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить отзыв' }))
  const dialog = await screen.findByRole('dialog', { name: 'Удалить отзыв?' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
  await screen.findByText('Отзыв удалён.')
  expect(await reviewApi.getOwnReview(product.id)).toBeNull()
  expect(screen.getByText('Нет оценок')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Оставить отзыв' }))
  fireEvent.click(screen.getByRole('radio', { name: '2 из 5' }))
  fireEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
  await screen.findByText('Отзыв сохранён.')
  const replacement = (await reviewApi.getOwnReview(product.id))!
  expect(replacement).toMatchObject({ rating: 2, comment: null, version: 1, is_hidden: false })
  expect(replacement.id).not.toBe(created.id)
  view.unmount()
  await reviewApi.deleteReview(replacement.id, replacement.version)
})

it('resolves real author and administrator version conflicts without repeating successful writes', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created = await reviewApi.createReview(product.id, {
    rating: 4,
    comment: 'Исходная версия',
  })
  const customerCookies = browser
  let view = mountReviewRoute(`/products/${product.slug}`)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: 'Моя редакция <b>чай</b>\n🍵' },
  })
  activate(new Map())
  const admin = await signIn('admin')
  const literalReason = '<img src=x onerror=alert(1)> Проверка причины'
  await reviewApi.hideReview(created.id, { version: 1, reason: literalReason })
  const adminCookies = browser
  activate(customerCookies)
  const liveFetch = fetch
  let loseUpdate = true
  let loseRestore = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await liveFetch(input, init)
      if (
        response.ok &&
        loseUpdate &&
        init?.method === 'PUT' &&
        String(input).endsWith(`/reviews/${created.id}`)
      ) {
        loseUpdate = false
        throw new TypeError('Lost successful update reply')
      }
      if (
        response.ok &&
        loseRestore &&
        init?.method === 'POST' &&
        String(input).endsWith(`/admin/reviews/${created.id}/restore`)
      ) {
        loseRestore = false
        throw new TypeError('Lost successful restore reply')
      }
      return response
    }),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  await screen.findByText(/Состояние отзыва изменилось/)
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue(
    'Моя редакция <b>чай</b>\n🍵',
  )
  await checkReviewState()
  await screen.findByRole('region', { name: 'Актуальный отзыв на сервере' })
  await screen.findByRole('heading', { name: 'Отзывов пока нет' })
  expect(view.container.querySelector('.own-review__hidden img')).toBeNull()
  expect(screen.getByText(literalReason)).toBeInTheDocument()
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Сохранить мою редакцию' })).toBeEnabled(),
  )
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить мою редакцию' }))
  await screen.findByText(/Не удалось подтвердить результат/)
  await checkReviewState()
  await screen.findByText('Отзыв уже сохранён на сервере.')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({
    id: created.id,
    version: 3,
    comment: 'Моя редакция <b>чай</b>\n🍵',
    is_hidden: true,
  })
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) => init?.method === 'PUT' && String(url).endsWith(`/reviews/${created.id}`),
      ),
  ).toHaveLength(2)
  view.unmount()

  activate(adminCookies)
  applyAuthenticatedSession(queryClient, admin.user, admin.cart)
  view = mountReviewRoute(`/admin/reviews?product_id=${product.id}&is_hidden=true`)
  fireEvent.click(await screen.findByRole('button', { name: 'Восстановить отзыв' }))
  const dialog = await screen.findByRole('dialog', { name: 'Восстановить отзыв?' })
  activate(customerCookies)
  await reviewApi.updateReview(created.id, {
    version: 3,
    rating: 3,
    comment: 'Другая вкладка <script>чай</script>',
  })
  activate(adminCookies)
  fireEvent.click(within(dialog).getByRole('button', { name: 'Восстановить' }))
  await within(dialog).findByText(/Отзыв изменился/)
  await checkReviewState(dialog)
  await within(dialog).findByText('Другая вкладка <script>чай</script>')
  expect(dialog.querySelector('script,img')).toBeNull()
  await waitFor(() =>
    expect(within(dialog).getByRole('button', { name: 'Восстановить' })).toBeEnabled(),
  )
  fireEvent.click(within(dialog).getByRole('button', { name: 'Восстановить' }))
  await within(dialog).findByText(/Не удалось подтвердить результат/)
  await checkReviewState(dialog)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(
        ([url, init]) =>
          init?.method === 'POST' && String(url).endsWith(`/admin/reviews/${created.id}/restore`),
      ),
  ).toHaveLength(2)
  expect((await reviewApi.listProductReviews(product.id)).items[0]).toMatchObject({
    comment: 'Другая вкладка <script>чай</script>',
  })
  view.unmount()
  activate(customerCookies)
  await reviewApi.deleteReview(created.id, 5)
})

it('preserves a real replacement review after losing the reply to an old deletion', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created = await reviewApi.createReview(product.id, { rating: 5, comment: 'Прежний отзыв' })
  const view = mountReviewRoute(`/products/${product.slug}`)
  const liveFetch = fetch
  let replacement: OwnReview | null = null
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await liveFetch(input, init)
      if (
        response.ok &&
        init?.method === 'DELETE' &&
        new URL(String(input)).pathname.endsWith(`/reviews/${created.id}`)
      ) {
        replacement = await reviewApi.createReview(product.id, {
          rating: 2,
          comment: 'Новый отзыв после удаления',
        })
        throw new TypeError('Old DELETE committed; reply lost after replacement creation')
      }
      return response
    }),
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Удалить отзыв' }))
  const dialog = await screen.findByRole('dialog', { name: 'Удалить отзыв?' })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить отзыв' }))
  await within(dialog).findByText(/Не удалось подтвердить результат/)
  await checkReviewState(dialog)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await screen.findByText('Прежний отзыв удалён. Новый отзыв сохранён без изменений.')
  const currentReplacement = (await reviewApi.getOwnReview(product.id))!
  expect(currentReplacement).toEqual(replacement)
  expect(currentReplacement.id).not.toBe(created.id)
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(
    1,
  )
  expect(
    within(screen.getByRole('region', { name: 'Ваш сохранённый отзыв' })).getByText(
      'Новый отзыв после удаления',
    ),
  ).toBeInTheDocument()
  view.unmount()
  await reviewApi.deleteReview(currentReplacement.id, currentReplacement.version)
})

function mountReviewRoute(path: string) {
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(RouterProvider, {
        router: createMemoryRouter(routes, { initialEntries: [path] }),
      }),
    ),
  )
}

it('keeps author review actions on a product archived by another browser and recovers after restoration', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created = await reviewApi.createReview(product.id, {
    rating: 4,
    comment: 'Отзыв об архивном товаре',
  })
  const view = mountReviewRoute(`/products/${product.slug}`)
  await screen.findByRole('button', { name: 'Изменить отзыв' })
  const customerCookies = browser
  activate(new Map())
  await signIn('admin')
  await changeStaffProductStatus(product.id, 'archive')
  const adminCookies = browser
  activate(customerCookies)
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: productDetailQuery(product.slug).queryKey })
  })
  await screen.findByRole('heading', { name: 'Товар не найден' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Изменить отзыв' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Изменить отзыв' }))
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue(
    'Отзыв об архивном товаре',
  )
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: 'Правка после архивирования' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить изменения' }))
  await screen.findByText('Отзыв сохранён.')
  expect(await reviewApi.getOwnReview(product.id)).toMatchObject({
    id: created.id,
    version: 2,
    comment: 'Правка после архивирования',
  })
  fireEvent.click(screen.getByRole('button', { name: 'Удалить отзыв' }))
  fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'Удалить отзыв?' })).getByRole('button', {
      name: 'Удалить отзыв',
    }),
  )
  await screen.findByText('Отзыв удалён.')
  await expect(reviewApi.getOwnReview(product.id)).rejects.toMatchObject({
    code: 'PRODUCT_NOT_FOUND',
  })
  expect(screen.queryByRole('button', { name: 'Опубликовать отзыв' })).toBeNull()
  activate(adminCookies)
  await changeStaffProductStatus(product.id, 'restore')
  await changeStaffProductStatus(product.id, 'publish')
  activate(customerCookies)
  fireEvent.click(screen.getByRole('button', { name: 'Проверить доступность товара' }))
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Товар не найден' })).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: 'Оставить отзыв' })).toBeEnabled())
  expect(await reviewApi.getOwnReview(product.id)).toBeNull()
  view.unmount()
  // A direct numeric address can also resolve the private review after public detail returns 404.
  const replacement = await reviewApi.createReview(product.id, { rating: 3 })
  activate(adminCookies)
  await changeStaffProductStatus(product.id, 'archive')
  activate(customerCookies)
  queryClient.clear()
  const directView = mountReviewRoute(`/products/${product.id}`)
  await screen.findByRole('heading', { name: 'Товар не найден' })
  expect(await screen.findByRole('button', { name: 'Изменить отзыв' })).toBeEnabled()
  directView.unmount()
  await reviewApi.deleteReview(replacement.id, replacement.version)
  activate(adminCookies)
  await changeStaffProductStatus(product.id, 'restore')
  await changeStaffProductStatus(product.id, 'publish')
})

it('clears review drafts after real blocking and removes moderation after a server role downgrade', async () => {
  const product = await selectProduct()
  const customer = await signIn('customer')
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  const created = await reviewApi.createReview(product.id, {
    rating: 4,
    comment: 'Сохранённый отзыв',
  })
  let view = mountReviewRoute(`/products/${product.slug}`)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Комментарий' }), {
    target: { value: 'Черновик старого сеанса' },
  })
  const customerCookies = browser
  activate(new Map())
  await signIn('admin')
  await changeAdminUserBlock(customer.user.id, 'block')
  const adminCookies = browser
  activate(customerCookies)
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: reviewQueries.own(product.id, customer.user).queryKey,
    })
  })
  await screen.findByRole('link', { name: 'Войти для отзыва' })
  expect(screen.queryByRole('textbox', { name: 'Комментарий' })).toBeNull()
  expect(queryClient.getQueriesData({ queryKey: ['private', 'reviews'] })).toEqual([])
  expect(
    (await reviewApi.listProductReviews(product.id)).items.some(
      (review) => review.id === created.id,
    ),
  ).toBe(true)
  view.unmount()
  activate(adminCookies)
  await changeAdminUserBlock(customer.user.id, 'unblock')
  activate(customerCookies)
  expect(await getCurrentUser()).toBeNull()
  const renewed = await signIn('customer')
  applyAuthenticatedSession(queryClient, renewed.user, renewed.cart)
  const renewedCookies = browser
  view = mountReviewRoute(`/products/${product.slug}`)
  fireEvent.click(await screen.findByRole('button', { name: 'Изменить отзыв' }))
  expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue('Сохранённый отзыв')
  view.unmount()

  activate(adminCookies)
  const staffUsers = await queryClient.fetchQuery(
    adminUsersQuery(1, 'staff@review.example.com', 'STAFF', 'active'),
  )
  const staff = staffUsers.items.find((user) => user.email === 'staff@review.example.com')!
  await changeAdminUserRole(staff.id, 'ADMIN')
  activate(new Map())
  const moderator = await signIn('staff')
  applyAuthenticatedSession(queryClient, moderator.user, moderator.cart)
  const moderatorCookies = browser
  view = mountReviewRoute(`/admin/reviews?product_id=${product.id}`)
  fireEvent.click(await screen.findByRole('button', { name: 'Скрыть отзыв' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Причина скрытия' }), {
    target: { value: 'Несохранённая причина' },
  })
  activate(adminCookies)
  await changeAdminUserRole(staff.id, 'STAFF')
  activate(moderatorCookies)
  await act(async () => {
    await queryClient.fetchQuery({ ...currentUserQuery, staleTime: 0 })
  })
  await waitFor(() =>
    expect(
      screen.getByRole('heading', { level: 1, name: 'Недостаточно прав' }),
    ).toBeInTheDocument(),
  )
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(
    queryClient
      .getQueriesData({ queryKey: ['private', 'reviews'] })
      .filter(([, data]) => data !== undefined),
  ).toEqual([])
  expect(
    (await reviewApi.listProductReviews(product.id)).items.some(
      (review) => review.id === created.id,
    ),
  ).toBe(true)
  view.unmount()
  activate(renewedCookies)
  await reviewApi.deleteReview(created.id, created.version)
})

async function order(ownerId: number | null) {
  const product = await selectProduct()
  await addCartItem(product.sku.id, 1)
  const preview = await previewCheckout()
  const attempt = ensureOrderAttempt(
    undefined,
    ownerId,
    { customer_name: 'Проверка интеграции', phone: '+79141234567', email: '', comment: '' },
    preview,
  )
  const created = await createOrder(attempt)
  expect(await createOrder(attempt)).toEqual(created)
  expect((await queryClient.fetchQuery({ ...cartQuery, staleTime: 0 })).items).toEqual([])
  return { created, product }
}

it('reads the real catalog, pagination, guest cookies, checkout and public order', async () => {
  expect(await getCurrentUser()).toBeNull()
  expect((await queryClient.fetchQuery(categoriesQuery())).length).toBeGreaterThan(0)
  const second = await queryClient.fetchQuery(productsQuery('page=2&page_size=12', 2, 12))
  expect(second.items).toHaveLength(12)
  const { created } = await order(null)
  const snapshot = await getPublicOrder(created.public_id)
  expect(snapshot.status).toBe('NEW')
  expect(snapshot.total_quantity).toBe(1)
  expect(browser.has(guestCookieName)).toBe(true)
  expect(browser.has(csrfCookieName)).toBe(true)
  expect(browser.has(sessionCookieName)).toBe(false)
  await expect(api.request('/me/orders')).rejects.toMatchObject({ status: 401 })
  const response = await nativeFetch(baseUrl + '/categories', { headers: { Origin: origin } })
  expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  expect(response.headers.get('access-control-allow-credentials')).toBe('true')
})

it('persists registration, merges the guest cart and cancels an account order', async () => {
  const product = await selectProduct()
  await addCartItem(product.sku.id, 1)
  const email = `registered-${crypto.randomUUID()}@example.com`
  await register({
    name: 'Новый покупатель',
    email,
    password,
    passwordConfirm: password,
    documents_accepted: true,
  })
  await expect(login({ email, password })).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' })
  await confirmEmail(await registrationToken(email))
  const signedIn = await login({ email, password })
  expect(signedIn.user.email).toBe(email)
  expect(signedIn.cart.total_quantity).toBe(1)
  const updated = await updateCurrentUser({ name: 'Измененное имя', email })
  expect(updated.name).toBe('Измененное имя')
  const preview = await previewCheckout()
  const attempt = ensureOrderAttempt(
    undefined,
    signedIn.user.id,
    { customer_name: updated.name, phone: '+79141234567', email, comment: '' },
    preview,
  )
  const created = await createOrder(attempt)
  const orders = await queryClient.fetchQuery(accountOrdersQuery(1))
  const own = orders.items.find((item) => item.public_id === created.public_id)!
  expect((await cancelAccountOrder(String(own.id))).status).toBe('CANCELLED')
  await logout()
  expect(await getCurrentUser()).toBeNull()
  const anotherLogin = await login({ email, password })
  expect(anotherLogin.user.name).toBe(updated.name)
})

it('fulfills an order with stock movements and rejects administrator access for staff', async () => {
  const customer = await signIn('customer')
  const { created, product } = await order(customer.user.id)
  activate(new Map())
  await signIn('staff')
  await expect(api.request('/admin/users')).rejects.toMatchObject({
    status: 403,
    code: 'FORBIDDEN',
  })
  const queue = await queryClient.fetchQuery(staffOrdersQuery(1, 'NEW'))
  const pending = queue.items.find((item) => item.public_id === created.public_id)!
  const before = await queryClient.fetchQuery(staffInventoryDetailQuery(String(product.sku.id)))
  for (const command of ['start-assembling', 'mark-ready', 'complete'] as const)
    await runStaffOrderCommand(String(pending.id), command)
  const after = await queryClient.fetchQuery({
    ...staffInventoryDetailQuery(String(product.sku.id)),
    staleTime: 0,
  })
  expect(after.on_hand).toBe(before.on_hand - 1)
  const receipt = await receiveStock(product.sku.id, 2, 'Проверка поступления')
  expect(receipt.on_hand).toBe(after.on_hand + 2)
  await writeOffStock(product.sku.id, 1, 'Проверка списания')
  const movements = await queryClient.fetchQuery(staffStockMovementsQuery(product.sku.id, 1))
  expect(movements.items.map((item) => item.type)).toEqual(
    expect.arrayContaining(['SALE', 'RECEIPT', 'WRITE_OFF']),
  )
})

it('uses real category, brand and product commands without losing characteristics', async () => {
  await signIn('admin')
  const slug = `review-${crypto.randomUUID()}`
  const category = await saveAdminCategory({
    name: 'Проверка категорий',
    slug,
    parent_id: null,
    description: null,
  })
  expect(
    (await queryClient.fetchQuery(adminCategoriesQuery)).some((item) => item.id === category.id),
  ).toBe(true)
  const brand = await saveStaffBrand({ name: 'Review brand', slug })
  const product = await saveStaffProduct({
    name: 'Проверка товара',
    category_id: category.id,
    brand_id: brand.id,
    country_of_origin: 'JP',
    description: 'Проверка карточки',
    manufacturer: '',
    ingredients: '',
    characteristics: { Тип: 'Уход' },
    sku: { price: '120.50', net_quantity: '50', net_unit: 'ML' },
  })
  const saved = await queryClient.fetchQuery(staffProductQuery(String(product.id)))
  expect(saved.characteristics).toEqual({ Тип: 'Уход' })
  expect(saved.slug).toBe(String(saved.id))
  expect(saved.sku.sku).toMatch(/^MID-\d{6}$/)
  await expect(changeAdminCategoryState(category.id, 'archive')).rejects.toMatchObject({
    status: 409,
    code: 'CATEGORY_DEPENDENCY_CONFLICT',
  })
  const free = await saveAdminCategory({
    name: 'Свободная категория',
    slug: slug + '-free',
    parent_id: null,
  })
  expect((await changeAdminCategoryState(free.id, 'archive')).is_active).toBe(false)
  expect((await changeAdminCategoryState(free.id, 'restore')).is_active).toBe(true)
})

it('revokes another browser session on blocking and clears private cache on account change', async () => {
  const customerCookies = browser
  const customer = await signIn('customer')
  const customerClient = createQueryClient()
  applyAuthenticatedSession(customerClient, customer.user, customer.cart)
  await customerClient.fetchQuery(accountOrdersQuery(1))
  applyAuthenticatedSession(queryClient, customer.user, customer.cart)
  await queryClient.fetchQuery(accountOrdersQuery(1))
  activate(new Map())
  await beginSessionTransition(queryClient)
  const admin = await signIn('admin')
  applyAuthenticatedSession(queryClient, admin.user, admin.cart)
  expect(queryClient.getQueriesData({ queryKey: ['private', 'orders'] })).toEqual([])
  const users = await queryClient.fetchQuery(
    adminUsersQuery(1, customer.user.email, 'CUSTOMER', 'active'),
  )
  expect(users.items.some((item) => item.id === customer.user.id)).toBe(true)
  await expect(changeAdminUserRole(admin.user.id, 'CUSTOMER')).rejects.toMatchObject({
    status: 409,
    code: 'SELF_ADMIN_CHANGE',
  })
  await changeAdminUserRole(customer.user.id, 'STAFF')
  await changeAdminUserBlock(customer.user.id, 'block')
  const adminCookies = browser
  activate(customerCookies)
  expect(await customerClient.fetchQuery({ ...currentUserQuery, staleTime: 0 })).toBeNull()
  expect(customerClient.getQueriesData({ queryKey: ['private', 'orders'] })).toEqual([])
  customerClient.clear()
  activate(adminCookies)
  await changeAdminUserBlock(customer.user.id, 'unblock')
  await changeAdminUserRole(customer.user.id, 'CUSTOMER')
  activate(customerCookies)
  expect(await getCurrentUser()).toBeNull()
  await signIn('customer')
  await logout()
  clearAuthenticatedSession(queryClient)
  expect(queryClient.getQueriesData({ queryKey: ['private', 'admin'] })).toEqual([])
})

it('preserves cart state on a real conflict and forwards request cancellation', async () => {
  const product = await selectProduct()
  await expect(addCartItem(product.sku.id, 99)).rejects.toMatchObject({
    status: 409,
    code: 'QUANTITY_CONFLICT',
  })
  expect((await queryClient.fetchQuery({ ...cartQuery, staleTime: 0 })).items).toEqual([])
  const controller = new AbortController()
  const request = api.request('/products', { signal: controller.signal })
  controller.abort()
  await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  const rejected = await nativeFetch(baseUrl + '/auth/csrf', {
    headers: { Origin: 'https://foreign.example' },
  })
  expect(rejected.status).toBe(403)
})
