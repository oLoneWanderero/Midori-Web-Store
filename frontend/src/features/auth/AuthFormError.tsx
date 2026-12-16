import type { FieldValues, Path, UseFormSetError } from 'react-hook-form'
import { presentAuthError } from './model'

export function applyAuthError<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  allowedFields: readonly Path<T>[],
) {
  const presentation = presentAuthError(error)
  let firstField = true
  for (const field of allowedFields) {
    const message = presentation.fields[field as keyof typeof presentation.fields]
    if (!message) continue
    setError(field, { type: 'server', message }, { shouldFocus: firstField })
    firstField = false
  }
  if (firstField)
    setError('root.server', {
      type: 'server',
      message: presentation.message ?? 'Проверьте введенные данные.',
    })
}
