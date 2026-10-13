import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PropsWithChildren } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Cart } from '../../entities/cart/model'
import { addCartItem, cartQueryKey } from '../../entities/cart/model'
import { ApiError } from '../../shared/api'
import {
  applyAuthenticatedSession,
  beginSessionTransition,
  clearAuthenticatedSession,
  resumeSessionQueries,
} from '../auth/session-cache'
import { useCartMutation } from './useCartMutation'

const empty: Cart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' }
const accountCart: Cart = {
  items: [
    {
      sku_id: 21,
      product_slug: 'account-product',
      name: 'Товар аккаунта',
      image_url: null,
      quantity: 1,
      unit_price: '10.00',
      line_total: '10.00',
      available: true,
    },
  ],
  total_quantity: 1,
  total: '10.00',
  currency: 'RUB',
}
const user = { id: 1, name: 'Анна', email: 'anna@example.com', role: 'CUSTOMER' as const }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept
    reject = fail
  })
  return { promise, resolve, reject }
}

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 3 } },
  })
  client.setQueryData(cartQueryKey, empty)
  function wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return { client, wrapper }
}

describe('cart changes across session transitions', () => {
  it('cancels a background read started while writes are queued so its late response cannot replace the final cart', async () => {
    const { client, wrapper } = setup()
    const write = deferred<Cart>()
    const read = deferred<Cart>()
    const firstSend = vi.fn(() => write.promise)
    const nextSend = vi.fn(async () => accountCart)
    const { result } = renderHook(
      () => ({
        first: useCartMutation(firstSend),
        next: useCartMutation(nextSend),
      }),
      { wrapper },
    )
    act(() => {
      result.current.first.mutate()
      result.current.next.mutate()
    })
    await waitFor(() => expect(firstSend).toHaveBeenCalledTimes(1))
    let signal: AbortSignal | undefined
    const loading = client
      .fetchQuery({
        queryKey: cartQueryKey,
        queryFn: ({ signal: requestSignal }) => {
          signal = requestSignal
          return read.promise
        },
        staleTime: 0,
      })
      .catch(() => undefined)
    await waitFor(() => expect(signal).toBeDefined())
    act(() => write.resolve(empty))
    await waitFor(() => expect(result.current.next.isSuccess).toBe(true))
    expect(signal?.aborted).toBe(true)
    await act(async () => {
      read.resolve(empty)
      await loading
    })
    expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
  })

  it.each(['login', 'logout'] as const)(
    'ignores a late successful response after %s',
    async (action) => {
      const { client, wrapper } = setup()
      const reply = deferred<Cart>()
      let signal: AbortSignal | undefined
      const send = vi.fn((_variables: void, requestSignal: AbortSignal) => {
        signal = requestSignal
        return reply.promise // A transport may still deliver a response after cancellation.
      })
      const { result } = renderHook(() => useCartMutation(send), { wrapper })
      act(() => result.current.mutate())
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
      await act(() => beginSessionTransition(client))
      expect(signal?.aborted).toBe(true)
      if (action === 'login') applyAuthenticatedSession(client, user, accountCart)
      else {
        clearAuthenticatedSession(client)
        client.setQueryData(cartQueryKey, accountCart)
      }
      const invalidate = vi.spyOn(client, 'invalidateQueries')
      await act(async () => {
        reply.resolve(empty)
        await reply.promise
      })
      await waitFor(() => expect(result.current.isError).toBe(true))
      expect(result.current.error).toMatchObject({ code: 'SESSION_CHANGED' })
      expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
      expect(invalidate).not.toHaveBeenCalled()
    },
  )

  it('does not let a late failure invalidate the new owner cart', async () => {
    const { client, wrapper } = setup()
    const reply = deferred<Cart>()
    const send = vi.fn(() => reply.promise)
    const { result } = renderHook(() => useCartMutation(send), { wrapper })
    act(() => result.current.mutate())
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    applyAuthenticatedSession(client, user, accountCart)
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    act(() => reply.reject(new ApiError('NETWORK_ERROR', 'Connection lost')))
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('cancels an old queued operation before it can use new cookies', async () => {
    const { client, wrapper } = setup()
    const reply = deferred<Cart>()
    const firstSend = vi.fn(() => reply.promise)
    const queuedSend = vi.fn(async () => empty)
    const { result } = renderHook(
      () => ({
        first: useCartMutation(firstSend),
        queued: useCartMutation(queuedSend),
      }),
      { wrapper },
    )
    act(() => {
      result.current.first.mutate()
      result.current.queued.mutate()
    })
    await waitFor(() => expect(firstSend).toHaveBeenCalledTimes(1))
    expect(queuedSend).not.toHaveBeenCalled()
    await act(() => beginSessionTransition(client))
    applyAuthenticatedSession(client, user, accountCart)
    act(() => reply.resolve(empty))
    await waitFor(() => expect(result.current.queued.isError).toBe(true))
    expect(queuedSend).not.toHaveBeenCalled()
    expect(result.current.queued.error).toMatchObject({ code: 'SESSION_CHANGED' })
    expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
  })

  it('blocks changes during transition and resumes with a fresh owner after a failed login', async () => {
    const { client, wrapper } = setup()
    const send = vi
      .fn<(quantity: number, signal: AbortSignal) => Promise<Cart>>()
      .mockResolvedValue(accountCart)
    const { result } = renderHook(() => useCartMutation(send), { wrapper })
    await act(() => beginSessionTransition(client))
    act(() => result.current.mutate(2))
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(send).not.toHaveBeenCalled()
    resumeSessionQueries(client)
    act(() => result.current.mutate(3))
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toBe(3)
    expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
  })

  it('serializes different cart controls and invalidates only the current cart after a lost response', async () => {
    const { client, wrapper } = setup()
    const reply = deferred<Cart>()
    const firstSend = vi.fn(() => reply.promise)
    const nextSend = vi
      .fn<(quantity: number, signal: AbortSignal) => Promise<Cart>>()
      .mockResolvedValue(accountCart)
    const { result } = renderHook(
      () => ({
        first: useCartMutation(firstSend),
        next: useCartMutation(nextSend),
      }),
      { wrapper },
    )
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    act(() => {
      result.current.first.mutate()
      result.current.next.mutate(3)
    })
    await waitFor(() => expect(firstSend).toHaveBeenCalledTimes(1))
    expect(nextSend).not.toHaveBeenCalled()
    act(() => reply.reject(new ApiError('NETWORK_ERROR', 'Connection lost')))
    await waitFor(() => expect(result.current.next.isSuccess).toBe(true))
    expect(firstSend).toHaveBeenCalledTimes(1) // Never replay the POST, even with global retries.
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(nextSend).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
  })

  it('does not dispatch a cart write if ownership changes during CSRF preparation', async () => {
    const { client, wrapper } = setup()
    const csrf = deferred<Response>()
    const fetch = vi.fn(() => csrf.promise)
    document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    vi.stubGlobal('fetch', fetch)
    try {
      const { result } = renderHook(
        () => useCartMutation((_variables, signal) => addCartItem(21, 1, signal)),
        { wrapper },
      )
      act(() => result.current.mutate())
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
      await act(() => beginSessionTransition(client))
      applyAuthenticatedSession(client, user, accountCart)
      document.cookie = 'csrf_token=test-csrf; Path=/'
      act(() => csrf.resolve(new Response(null, { status: 204 })))
      await waitFor(() => expect(result.current.isError).toBe(true))
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(client.getQueryData(cartQueryKey)).toEqual(accountCart)
    } finally {
      vi.unstubAllGlobals()
      document.cookie = 'csrf_token=; Max-Age=0; Path=/'
    }
  })
})
