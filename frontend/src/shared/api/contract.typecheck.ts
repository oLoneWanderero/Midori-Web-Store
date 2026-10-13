import type { expectTypeOf } from 'vitest'
import type { withApiContract, Schema } from './contract'

// Compiled by tsc; this function is never executed or imported by the application.
export async function checkApiContract(
  client: ReturnType<typeof withApiContract>,
  expectType: typeof expectTypeOf,
) {
  const user = await client.request('/auth/me')
  expectType(user).toEqualTypeOf<Schema<'CurrentUserResponse'>>()
  // @ts-expect-error An undeclared API route must not compile.
  await client.request('/not-implemented')
  // @ts-expect-error The catalog cannot be deleted.
  await client.request('/products', { method: 'DELETE' })
  // @ts-expect-error A product detail requires its path parameter.
  await client.request('/products/{slug}')
  // @ts-expect-error A cart quantity must be numeric.
  await client.request('/cart/items', { method: 'POST', body: { sku_id: 1, quantity: '2' } })
  // @ts-expect-error Login requires its request body.
  await client.request('/auth/login', { method: 'POST' })
  // @ts-expect-error Role assignment is not a registration field.
  await client.request('/auth/register', {
    method: 'POST',
    body: { name: 'Анна', email: 'anna@example.com', password: 'test-password', role: 'ADMIN' },
  })
}
