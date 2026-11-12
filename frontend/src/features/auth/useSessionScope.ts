import { useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { sessionScopeStore } from '../../shared/api/session-scope'

export function useSessionScope() {
  const store = sessionScopeStore(useQueryClient())
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
}
