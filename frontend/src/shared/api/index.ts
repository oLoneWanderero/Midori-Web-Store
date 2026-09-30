import { createApiClient } from './client'
import type { Transport } from './client'

const fixtureTransport =
  import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_API === 'true'
    ? import('./testing/transport').then(({ createFixtureTransport }) => {
        const scenario = import.meta.env.VITE_MOCK_SCENARIO
        let storage: Storage | undefined
        try {
          storage = window.sessionStorage
        } catch {
          storage = undefined
        }
        return createFixtureTransport(
          scenario === 'empty' || scenario === 'error' || scenario === 'slow'
            ? scenario
            : 'success',
          storage,
        )
      })
    : undefined

const transport: Transport = fixtureTransport
  ? async (input, init) => (await fixtureTransport)(input, init)
  : (input, init) => globalThis.fetch(input, init)

export const api = createApiClient({
  baseUrl: import.meta.env.VITE_API_BASE_URL || '/api/v1',
  transport,
})
export { ApiError } from './errors'
