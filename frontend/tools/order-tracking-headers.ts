import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

function protectTrackingPage(request: IncomingMessage, response: ServerResponse, next: () => void) {
  const path = request.url?.split('?')[0]
  if (path?.startsWith('/order/')) {
    // Vite's HTML middleware otherwise replaces no-store with no-cache.
    const setHeader = response.setHeader
    response.setHeader = function (name, value) {
      return setHeader.call(this, name, name.toLowerCase() === 'cache-control' ? 'no-store' : value)
    }
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Referrer-Policy', 'same-origin')
    response.setHeader('X-Robots-Tag', 'noindex, nofollow')
    response.setHeader('X-Content-Type-Options', 'nosniff')
  }
  next()
}

export function orderTrackingHeaders(): Plugin {
  return {
    name: 'order-tracking-headers',
    configureServer(server) {
      server.middlewares.use(protectTrackingPage)
    },
    configurePreviewServer(server) {
      server.middlewares.use(protectTrackingPage)
    },
  }
}
