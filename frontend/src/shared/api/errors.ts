export class ApiError extends Error {
  readonly code: string
  readonly status: number | undefined
  readonly details: unknown

  constructor(code: string, message: string, status?: number, details?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.details = details
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function responseError(status: number, body: unknown): ApiError {
  if (isRecord(body) && isRecord(body.error)) {
    const { code, message, details } = body.error
    if (typeof code === 'string' && typeof message === 'string') {
      return new ApiError(code, message, status, details)
    }
  }

  return new ApiError('HTTP_ERROR', 'Не удалось выполнить запрос. Попробуйте еще раз.', status)
}
