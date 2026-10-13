import type { QueryClient } from '@tanstack/react-query'

// Local request ownership only; cookies and authentication tokens never enter this state.
export type CartContext = Readonly<{ changing: boolean; controller: AbortController }>
const contexts = new WeakMap<QueryClient, CartContext>()

export function getCartContext(client: QueryClient): CartContext {
  let context = contexts.get(client)
  if (!context) {
    context = { changing: false, controller: new AbortController() }
    contexts.set(client, context)
  }
  return context
}

export function beginCartContextChange(client: QueryClient) {
  getCartContext(client).controller.abort()
  contexts.set(client, { changing: true, controller: new AbortController() })
}

export function finishCartContextChange(client: QueryClient) {
  getCartContext(client).controller.abort()
  contexts.set(client, { changing: false, controller: new AbortController() })
}

export function isCurrentCartContext(client: QueryClient, context: CartContext) {
  return context === getCartContext(client) && !context.changing
}
