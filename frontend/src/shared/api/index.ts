import { createApiClient } from './client'
import type { Transport } from './client'
import { withApiContract } from './contract'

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

const fetchTransport: Transport = (input, init) => globalThis.fetch(input, init)
const baseUrl = import.meta.env.VITE_API_BASE_URL || '/api/v1'
const csrfCookieName = import.meta.env.VITE_CSRF_COOKIE_NAME || 'csrf_token'

export const backendApi = withApiContract(
  createApiClient({ baseUrl, transport: fetchTransport, csrfCookieName }),
)

const transport: Transport = fixtureTransport
  ? async (input, init) => (await fixtureTransport)(input, init)
  : fetchTransport

export const api = withApiContract(
  createApiClient({
    baseUrl,
    transport,
    csrfCookieName,
  }),
)
export { ApiError } from './errors'
