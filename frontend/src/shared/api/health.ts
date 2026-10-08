import { queryOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { backendApi } from './index'
import { ApiError } from './errors'
import type { operations, paths } from './generated/schema'

export type HealthCheck = 'live' | 'ready'
type HealthResponse = operations['health_live']['responses'][200]['content']['application/json']

const endpoints = {
  live: '/api/v1/health/live',
  ready: '/api/v1/health/ready',
} as const satisfies Record<HealthCheck, keyof paths>

const healthSchema = z.object({ status: z.literal('ok') }) satisfies z.ZodType<HealthResponse>

export async function checkHealth(
  check: HealthCheck,
  signal?: AbortSignal,
): Promise<HealthResponse> {
  const path = endpoints[check].slice('/api/v1'.length)
  const response = await backendApi.request(path, signal ? { signal } : {})
  const parsed = healthSchema.safeParse(response)
  if (!parsed.success) {
    throw new ApiError('INVALID_RESPONSE', 'Сервер вернул некорректный ответ проверки.')
  }
  return parsed.data
}

export function healthQuery(check: HealthCheck) {
  return queryOptions({
    queryKey: ['backend', 'health', check],
    queryFn: ({ signal }) => checkHealth(check, signal),
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  })
}
