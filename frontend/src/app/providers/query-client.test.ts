import { expect, it } from 'vitest'
import { createQueryClient } from './query-client'
import { currentUserQueryKey } from '../../entities/user/model'
import { applyAuthenticatedSession } from '../../features/auth/session-cache'
import { ApiError } from '../../shared/api/errors'

const user = { id: 1, name: 'Анна', email: 'anna@example.com', role: 'ADMIN' as const }
const cart = { items: [], total_quantity: 0, total: '0.00', currency: 'RUB' as const }

it('clears private data when the backend confirms session revocation', async () => {
  const client = createQueryClient()
  applyAuthenticatedSession(client, user, cart)
  client.setQueryData(['private', 'orders'], { contact: 'private' })
  client.setQueryData(['catalog', 'products'], ['public'])
  await client.fetchQuery({
    queryKey: currentUserQueryKey,
    queryFn: async () => null,
    staleTime: 0,
  })
  expect(client.getQueryData(['private', 'orders'])).toBeUndefined()
  expect(client.getQueryData(['cart'])).toBeUndefined()
  expect(client.getQueryData(currentUserQueryKey)).toBeNull()
  expect(client.getQueryData(['catalog', 'products'])).toEqual(['public'])
  client.clear()
})

it('clears staff data after a server-side role change, retaining the new identity', async () => {
  const client = createQueryClient()
  applyAuthenticatedSession(client, user, cart)
  client.setQueryData(['private', 'staff', 'orders'], ['private'])
  const updated = { ...user, role: 'CUSTOMER' as const }
  await client.fetchQuery({
    queryKey: currentUserQueryKey,
    queryFn: async () => updated,
    staleTime: 0,
  })
  expect(client.getQueryData(['private', 'staff', 'orders'])).toBeUndefined()
  expect(client.getQueryData(currentUserQueryKey)).toEqual(updated)
  client.clear()
})

it('preserves the newly assigned cart on an explicit account change', () => {
  const client = createQueryClient()
  applyAuthenticatedSession(client, user, cart)
  applyAuthenticatedSession(client, { ...user, id: 2 }, cart)
  expect(client.getQueryData(['cart'])).toEqual(cart)
  client.clear()
})

it('discards private data after expiry while keeping the access error available', async () => {
  const client = createQueryClient()
  applyAuthenticatedSession(client, user, cart)
  client.setQueryData(['private', 'admin', 'users'], ['private'])
  await expect(
    client.fetchQuery({
      queryKey: currentUserQueryKey,
      staleTime: 0,
      queryFn: async () => {
        throw new ApiError('SESSION_EXPIRED', 'Expired', 401)
      },
    }),
  ).rejects.toMatchObject({ status: 401 })
  expect(client.getQueryData(['private', 'admin', 'users'])).toBeUndefined()
  expect(client.getQueryState(currentUserQueryKey)?.error).toMatchObject({
    code: 'SESSION_EXPIRED',
  })
  client.clear()
})
