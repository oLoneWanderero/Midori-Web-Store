import { createApiClient } from './client'
import type { Transport } from './client'

const transport: Transport = import.meta.env.DEV && import.meta.env.VITE_USE_MOCK_API === 'true'
  ? async (input, init) => {
    const { createFixtureTransport } = await import('./testing/transport')
    const scenario = import.meta.env.VITE_MOCK_SCENARIO
    return createFixtureTransport(scenario === 'empty' || scenario === 'error' || scenario === 'slow' ? scenario : 'success')(input, init)
  }
  : (input, init) => globalThis.fetch(input, init)

export const api = createApiClient({ baseUrl: import.meta.env.VITE_API_BASE_URL || '/api/v1', transport })
export { ApiError } from './errors'
