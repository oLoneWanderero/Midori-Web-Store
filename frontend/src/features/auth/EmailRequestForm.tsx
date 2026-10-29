import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Button, Input } from '../../shared/ui'
import { applyAuthError } from './AuthFormError'
import { emailRequestSchema } from './model'
import { requestEmail } from './email-actions'
import type { EmailRequestKind } from './email-actions'

export function EmailRequestForm({
  kind,
  initialEmail = '',
}: {
  kind: EmailRequestKind
  initialEmail?: string
}) {
  const mutation = useMutation({
    mutationFn: (values: { email: string }) => requestEmail(kind, values.email),
  })
  const {
    register,
    handleSubmit,
    clearErrors,
    setError,
    formState: { errors },
  } = useForm<{ email: string }>({
    resolver: zodResolver(emailRequestSchema),
    defaultValues: { email: initialEmail },
  })
  const submit = handleSubmit(async (values) => {
    clearErrors('root')
    mutation.reset()
    try {
      await mutation.mutateAsync(values)
    } catch (error) {
      applyAuthError(error, setError, ['email'])
    }
  })
  return (
    <form
      className="auth-form"
      noValidate
      onSubmit={(event) => {
        void submit(event)
      }}
    >
      <Input
        label="Электронная почта"
        type="email"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.email?.message}
        {...register('email')}
      />
      {mutation.isSuccess && (
        <p className="auth-card__notice" role="status">
          {kind === 'password-reset'
            ? 'Если для этой почты существует доступный аккаунт, мы отправили ссылку для восстановления пароля.'
            : 'Если регистрация ещё не завершена и срок подтверждения не истёк, мы отправили новое письмо.'}{' '}
          Проверьте также папку «Спам». Повторная отправка доступна через минуту.
        </p>
      )}
      {errors.root?.server?.message && (
        <p className="auth-form__error" role="alert">
          {errors.root.server.message}
        </p>
      )}
      <Button className="auth-form__submit" type="submit" loading={mutation.isPending}>
        {kind === 'password-reset' ? 'Отправить ссылку' : 'Отправить письмо повторно'}
      </Button>
    </form>
  )
}
