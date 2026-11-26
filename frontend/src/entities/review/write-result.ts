import { ApiError } from '../../shared/api/errors'

export function hasUnknownReviewResult(error: unknown) {
  return (
    (error instanceof ApiError &&
      (error.code === 'NETWORK_ERROR' ||
        error.code === 'INVALID_RESPONSE' ||
        (error.status !== undefined && error.status >= 500))) ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}
