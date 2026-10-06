import { queryOptions } from '@tanstack/react-query'
import { api } from '../../shared/api'
import { parseCategories } from './model'

export const categoriesQuery = () =>
  queryOptions({
    queryKey: ['catalog', 'categories'],
    queryFn: async ({ signal }) => parseCategories(await api.request('/categories', { signal })),
  })
