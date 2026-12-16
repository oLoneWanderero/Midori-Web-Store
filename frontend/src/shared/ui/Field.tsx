import { useId } from 'react'
import type { ComponentPropsWithRef, ReactNode } from 'react'

type FieldProps = { label: string; hint?: string | undefined; error?: string | undefined }

function Field({
  id,
  label,
  hint,
  error,
  children,
}: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="ui-field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="ui-field__hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="ui-field__error">
          {error}
        </p>
      )}
    </div>
  )
}

function descriptionIds(
  id: string,
  hint: string | undefined,
  error: string | undefined,
  describedBy: string | undefined,
) {
  return (
    [describedBy, hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') ||
    undefined
  )
}

export function Input({
  label,
  hint,
  error,
  id,
  className = '',
  'aria-describedby': describedBy,
  ...props
}: ComponentPropsWithRef<'input'> & FieldProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  return (
    <Field id={fieldId} label={label} hint={hint} error={error}>
      <input
        {...props}
        id={fieldId}
        className={`ui-control ${className}`}
        aria-invalid={error ? true : props['aria-invalid']}
        aria-describedby={descriptionIds(fieldId, hint, error, describedBy)}
      />
    </Field>
  )
}

export function Select({
  label,
  hint,
  error,
  id,
  className = '',
  'aria-describedby': describedBy,
  children,
  ...props
}: ComponentPropsWithRef<'select'> & FieldProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  return (
    <Field id={fieldId} label={label} hint={hint} error={error}>
      <select
        {...props}
        id={fieldId}
        className={`ui-control ${className}`}
        aria-invalid={error ? true : props['aria-invalid']}
        aria-describedby={descriptionIds(fieldId, hint, error, describedBy)}
      >
        {children}
      </select>
    </Field>
  )
}

export function Textarea({
  label,
  hint,
  error,
  id,
  className = '',
  'aria-describedby': describedBy,
  ...props
}: ComponentPropsWithRef<'textarea'> & FieldProps) {
  const generatedId = useId()
  const fieldId = id ?? generatedId
  return (
    <Field id={fieldId} label={label} hint={hint} error={error}>
      <textarea
        {...props}
        id={fieldId}
        className={`ui-control ui-textarea ${className}`}
        aria-invalid={error ? true : props['aria-invalid']}
        aria-describedby={descriptionIds(fieldId, hint, error, describedBy)}
      />
    </Field>
  )
}
