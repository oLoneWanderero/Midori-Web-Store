import { z } from 'zod'
import { ApiError } from '../../shared/api'

const slug = z
  .string()
  .trim()
  .min(2, 'Укажите адрес.')
  .max(100, 'Адрес слишком длинный.')
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Используйте строчные латинские буквы, цифры и дефисы.')
const name = z.string().trim().min(2, 'Укажите название.').max(100, 'Название слишком длинное.')

export const categoryFormSchema = z.object({
  name,
  slug,
  description: z.string().trim().max(1000, 'Описание слишком длинное.'),
  parent_id: z.string(),
})
export const brandFormSchema = z.object({ name, slug })
export type CategoryFormValues = z.infer<typeof categoryFormSchema>
export type BrandFormValues = z.infer<typeof brandFormSchema>

export function managementError(error: unknown) {
  if (error instanceof ApiError && error.code === 'CATEGORY_DELETE_DEPENDENCY_CONFLICT')
    return 'Сначала удалите или перенесите все товары и подразделы этой категории, включая архивные.'
  if (error instanceof ApiError && error.code === 'BRAND_DELETE_DEPENDENCY_CONFLICT')
    return 'Сначала удалите или перенесите все товары этого бренда, включая архивные.'
  if (error instanceof ApiError && error.code === 'SLUG_CONFLICT')
    return 'Такой адрес уже используется.'
  if (error instanceof ApiError && error.code === 'CATEGORY_DEPENDENCY_CONFLICT')
    return 'Сначала перенесите или архивируйте дочерние разделы и товары этой категории.'
  if (error instanceof ApiError && error.code === 'BRAND_DEPENDENCY_CONFLICT')
    return 'Сначала перенесите или архивируйте товары этого бренда.'
  if (error instanceof ApiError && error.code === 'CATEGORY_CYCLE')
    return 'Категорию нельзя переместить внутрь самой себя или её подраздела.'
  if (error instanceof ApiError && error.code === 'LAST_ADMIN')
    return 'Нельзя изменить роль или заблокировать последнего администратора.'
  if (error instanceof ApiError && error.code === 'SELF_ADMIN_CHANGE')
    return 'Нельзя изменить собственную роль или заблокировать свою учётную запись.'
  if (error instanceof ApiError && error.code === 'NETWORK_ERROR')
    return 'Не удалось связаться с сервером. Проверьте соединение.'
  return 'Не удалось сохранить изменение. Обновите данные и попробуйте ещё раз.'
}
