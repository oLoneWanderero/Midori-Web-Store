import type { QueryClient } from '@tanstack/react-query'

export type SessionScope = Readonly<{ revision: number; changing: boolean }>
const stores = new WeakMap<QueryClient, ReturnType<typeof createStore>>()

function createStore() {
  let value: SessionScope = { revision: 0, changing: false }
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    advance: (changing: boolean) => {
      value = { revision: value.revision + 1, changing }
      listeners.forEach((listener) => listener())
      return value
    },
  }
}

export function sessionScopeStore(client: QueryClient) {
  let store = stores.get(client)
  if (!store) {
    store = createStore()
    stores.set(client, store)
  }
  return store
}

export const getSessionScope = (client: QueryClient) => sessionScopeStore(client).getSnapshot()
export const advanceSessionScope = (client: QueryClient, changing = false) =>
  sessionScopeStore(client).advance(changing)
export const isCurrentSessionScope = (client: QueryClient, scope: SessionScope) =>
  getSessionScope(client) === scope && !scope.changing
