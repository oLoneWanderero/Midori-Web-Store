// Generated from backend/openapi.json by npm run api:types. Do not edit manually.

export interface paths {
  '/api/v1/auth/csrf': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /**
     * Prepare guest and signed CSRF cookies
     * @description Sets a host-only HttpOnly guest cookie and a readable signed CSRF cookie. Send its value in X-CSRF-Token, together with cookies and an allowed Origin (or Referer), on every unsafe request. Secure cookies are required in production. Valid cookies are reused; the response is never cached.
     */
    get: operations['auth_csrf']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/health/live': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Check that the API process responds */
    get: operations['health_live']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
  '/api/v1/health/ready': {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    /** Check that PostgreSQL is reachable */
    get: operations['health_ready']
    put?: never
    post?: never
    delete?: never
    options?: never
    head?: never
    patch?: never
    trace?: never
  }
}
export type webhooks = Record<string, never>
export interface components {
  schemas: {
    /** ErrorInfo */
    ErrorInfo: {
      /** Code */
      code: string
      /** Details */
      details: {
        [key: string]: components['schemas']['JsonValue']
      }
      /** Message */
      message: string
    }
    /** ErrorResponse */
    ErrorResponse: {
      error: components['schemas']['ErrorInfo']
      /**
       * Request Id
       * Format: uuid
       */
      request_id: string
    }
    /** HealthResponse */
    HealthResponse: {
      /**
       * Status
       * @constant
       */
      status: 'ok'
    }
    JsonValue: unknown
  }
  responses: never
  parameters: never
  requestBodies: never
  headers: never
  pathItems: never
}
export type $defs = Record<string, never>
export interface operations {
  auth_csrf: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      204: {
        headers: {
          [name: string]: unknown
        }
        content?: never
      }
      /** @description The browser source or cookies are invalid */
      403: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  health_live: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['HealthResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
  health_ready: {
    parameters: {
      query?: never
      header?: never
      path?: never
      cookie?: never
    }
    requestBody?: never
    responses: {
      /** @description The request could not be accepted */
      '4XX': {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Successful Response */
      200: {
        headers: {
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['HealthResponse']
        }
      }
      /** @description Request validation failed */
      422: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description Internal Server Error */
      500: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
      /** @description The database connection is unavailable */
      503: {
        headers: {
          /** @description Server-generated request identifier */
          'X-Request-ID'?: string
          [name: string]: unknown
        }
        content: {
          'application/json': components['schemas']['ErrorResponse']
        }
      }
    }
  }
}
