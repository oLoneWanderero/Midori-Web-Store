import { ApiError, responseError } from './errors'

export type Transport = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  query?: URLSearchParams
  signal?: AbortSignal | undefined
}

type ClientOptions = {
  baseUrl: string
  transport?: Transport
  getCsrfToken?: () => string | undefined
  csrfCookieName?: string
}

function readCsrfCookie(name: string): string | undefined {
  return document.cookie
    .split('; ')
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.slice(name.length + 1)
}

function validatePath(path: string) {
  if (!/^\/[a-zA-Z0-9_/-]*$/.test(path) || path.startsWith('//')) {
    throw new Error('API path must be an absolute path without query or traversal segments')
  }
}

export function createApiClient({
  baseUrl,
  transport = globalThis.fetch,
  csrfCookieName = 'csrf_token',
  getCsrfToken = () => readCsrfCookie(csrfCookieName),
}: ClientOptions) {
  const base = new URL(baseUrl, window.location.origin)
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error('Invalid API base URL')
  }

  let sessionRequest: Promise<void> | undefined

  async function send(
    path: string,
    options: RequestOptions = {},
    csrfToken?: string,
  ): Promise<unknown> {
    validatePath(path)

    const url = new URL(`${base.href.replace(/\/$/, '')}${path}`)
    if (options.query) url.search = options.query.toString()
    const method = options.method ?? 'GET'
    if (method === 'GET' && options.body !== undefined)
      throw new Error('GET requests cannot have a body')

    const headers = new Headers({ Accept: 'application/json' })
    const init: RequestInit = { method, headers, credentials: 'include', redirect: 'error' }
    if (options.signal) init.signal = options.signal
    if (options.body instanceof FormData) {
      init.body = options.body
    } else if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json')
      init.body = JSON.stringify(options.body)
    }
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken)

    let response: Response
    let body: unknown
    try {
      response = await transport(url, init)
      const text = await response.text()
      if (text) {
        try {
          body = JSON.parse(text) as unknown
        } catch {
          if (response.ok)
            throw new ApiError(
              'INVALID_RESPONSE',
              'Сервер вернул некорректный ответ.',
              response.status,
            )
        }
      } else if (response.ok && response.status !== 204) {
        throw new ApiError('INVALID_RESPONSE', 'Сервер вернул пустой ответ.', response.status)
      }
    } catch (error) {
      if (
        options.signal?.aborted ||
        (typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          error.name === 'AbortError')
      )
        throw error
      if (error instanceof ApiError) throw error
      throw new ApiError('NETWORK_ERROR', 'Не удалось связаться с сервером. Проверьте соединение.')
    }

    if (!response.ok) throw responseError(response.status, body)
    return body
  }

  async function ensureMutationSession(): Promise<void> {
    if (getCsrfToken()) return
    sessionRequest ??= send('/auth/csrf')
      .then(() => {
        if (!getCsrfToken())
          throw new ApiError(
            'CSRF_REQUIRED',
            'Не удалось подготовить защищённую сессию. Обновите страницу и попробуйте ещё раз.',
          )
      })
      .finally(() => {
        sessionRequest = undefined
      })
    await sessionRequest
  }

  return {
    ensureMutationSession,
    async request(path: string, options: RequestOptions = {}): Promise<unknown> {
      validatePath(path)
      const method = options.method ?? 'GET'
      if (method !== 'GET') {
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        await ensureMutationSession()
        if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        const csrfToken = getCsrfToken()
        if (!csrfToken)
          throw new ApiError(
            'CSRF_REQUIRED',
            'Не удалось подготовить защищённую сессию. Обновите страницу и попробуйте ещё раз.',
          )
        return send(path, options, csrfToken)
      }
      return send(path, options)
    },
  }
}
