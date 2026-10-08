import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkHealth } from './health'

afterEach(() => vi.unstubAllGlobals())

describe('real backend health checks', () => {
  it.each(['live', 'ready'] as const)(
    'requests %s with cookies and cancellation',
    async (check) => {
      const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: 'ok' }))
      vi.stubGlobal('fetch', transport)
      const controller = new AbortController()
      await expect(checkHealth(check, controller.signal)).resolves.toEqual({ status: 'ok' })
      const [input, options] = transport.mock.calls[0]!
      expect(new URL(String(input)).pathname).toBe(`/api/v1/health/${check}`)
      expect(options).toMatchObject({
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      })
    },
  )

  it('uses fetch even when development fixtures are enabled', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_USE_MOCK_API', 'true')
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: 'ok' })))
    try {
      const { checkHealth: realHealth } = await import('./health')
      await expect(realHealth('live')).resolves.toEqual({ status: 'ok' })
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it.each([{}, { status: 'failed' }, null])(
    'rejects an invalid success payload %j',
    async (payload) => {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload)))
      await expect(checkHealth('live')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    },
  )

  it('keeps the readiness error code and status from the backend', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json(
          {
            error: { code: 'UNAVAILABLE', message: 'Сервис временно недоступен.', details: {} },
            request_id: '10000000-0000-4000-8000-000000000001',
          },
          { status: 503 },
        ),
      ),
    )
    await expect(checkHealth('ready')).rejects.toMatchObject({ code: 'UNAVAILABLE', status: 503 })
  })
})
