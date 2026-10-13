import type { paths, components } from './generated/schema'
import type { createApiClient } from './client'

export type Schema<Name extends keyof components['schemas']> = components['schemas'][Name]
type Routes = {
  [Path in keyof paths as Path extends `/api/v1${infer Relative}` ? Relative : never]: paths[Path]
}
type ApiPath = keyof Routes
type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
type Method<Path extends ApiPath> = {
  [Verb in HttpMethod]: NonNullable<Routes[Path][Lowercase<Verb>]> extends never ? never : Verb
}[HttpMethod]
type Operation<Path extends ApiPath, Verb extends Method<Path>> = NonNullable<
  Routes[Path][Lowercase<Verb>]
>
type Json<Content> = Content extends { content: { 'application/json': infer Value } }
  ? Value
  : undefined
type Body<Op> = Op extends { requestBody?: infer Request }
  ? [NonNullable<Request>] extends [never]
    ? never
    : NonNullable<Request> extends { content: { 'multipart/form-data': unknown } }
      ? FormData
      : Json<NonNullable<Request>>
  : never
type BodyOption<Op> = Op extends { requestBody: unknown } ? { body: Body<Op> } : { body?: Body<Op> }
type PathOption<Op> = Op extends { parameters: { path: infer Params } }
  ? [Params] extends [never]
    ? { params?: never }
    : { params: Params }
  : { params?: never }
type Options<Path extends ApiPath, Verb extends Method<Path>> = {
  query?: URLSearchParams
  signal?: AbortSignal | undefined
} & PathOption<Operation<Path, Verb>> &
  BodyOption<Operation<Path, Verb>>
type Success<Op> = Op extends { responses: infer Responses }
  ? Json<Responses[Extract<keyof Responses, 200 | 201 | 204>]>
  : never
type GetPath = { [Path in ApiPath]: 'GET' extends Method<Path> ? Path : never }[ApiPath]

interface ContractRequest {
  <Path extends GetPath>(
    path: Path,
    ...args: Options<NoInfer<Path>, Extract<'GET', Method<Path>>> extends { params: unknown }
      ? [options: Options<NoInfer<Path>, Extract<'GET', Method<Path>>>]
      : [options?: Options<NoInfer<Path>, Extract<'GET', Method<Path>>>]
  ): Promise<Success<Operation<Path, Extract<'GET', Method<Path>>>>>
  <Path extends ApiPath, Verb extends Method<Path>>(
    path: Path,
    options: Options<NoInfer<Path>, NoInfer<Verb>> & { method: Verb },
  ): Promise<Success<Operation<Path, Verb>>>
}

function resolvePath(path: string, params: Record<string, string | number> = {}) {
  return path.replace(/\{([a-z_]+)\}/g, (_, key: string) => {
    const value = params[key]
    if (value === undefined || !/^[a-zA-Z0-9_-]+$/.test(String(value)))
      throw new Error('Invalid API path parameter')
    return String(value)
  })
}

export function withApiContract(client: ReturnType<typeof createApiClient>) {
  const request = async (
    path: string,
    options: {
      method?: HttpMethod
      body?: unknown
      query?: URLSearchParams
      signal?: AbortSignal | undefined
      params?: Record<string, string | number>
    } = {},
  ) => {
    const { params, ...requestOptions } = options
    return client.request(resolvePath(path, params), requestOptions)
  }
  return { ...client, request: request as ContractRequest }
}
