import type { Transport } from '../client'
import { categoryFixture } from './categories'
import { filterFixture, fixtureProductDetail, fixtureProductPage } from './products'

export type CatalogScenario = 'success' | 'empty' | 'error' | 'slow'

export function createFixtureTransport(scenario: CatalogScenario = 'success'): Transport {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const categories = url.pathname.endsWith('/categories')
    const filters = url.pathname.endsWith('/products/filters')
    const products = url.pathname.endsWith('/products')
    const detailMatch = filters ? null : url.pathname.match(/\/products\/([a-z0-9]+(?:-[a-z0-9]+)*)$/)
    if ((!categories && !filters && !products && !detailMatch) || (init?.method ?? 'GET') !== 'GET') {
      return Response.json({ error: { code: 'NOT_IMPLEMENTED', message: 'Тестовый ответ не задан.' } }, { status: 501 })
    }
    const signal = init?.signal
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new DOMException('Aborted', 'AbortError')) }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, scenario === 'slow' ? 3000 : 250)
      signal?.addEventListener('abort', abort, { once: true })
    })
    if (scenario === 'error' && (products || detailMatch)) return Response.json({ error: { code: 'UNAVAILABLE', message: 'Не удалось загрузить товары.' } }, { status: 503 })
    if (categories) return Response.json(categoryFixture)
    if (filters) return Response.json(filterFixture)
    if (detailMatch) {
      const detail = scenario === 'empty' ? undefined : fixtureProductDetail(detailMatch[1]!)
      return detail ? Response.json(detail) : Response.json({ error: { code: 'NOT_FOUND', message: 'Товар не найден.' } }, { status: 404 })
    }
    return Response.json(fixtureProductPage(url.searchParams, scenario === 'empty'))
  }
}
