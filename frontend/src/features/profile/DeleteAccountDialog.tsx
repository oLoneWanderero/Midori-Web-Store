import { useRef, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'
import { Button, Dialog, Input } from '../../shared/ui'
import { deleteAccountSchema, presentAccountDeletionError } from './model'

export function DeleteAccountDialog({
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  busy: boolean
  error: unknown
  onCancel: () => void
  onConfirm: (password: string) => Promise<void>
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const submittingRef = useRef(false)
  const [showPassword, setShowPassword] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<{ password: string }>({
    resolver: zodResolver(deleteAccountSchema),
    defaultValues: { password: '' },
  })
  const submit = handleSubmit(async ({ password }) => {
    try {
      await onConfirm(password)
    } catch {
      // The parent mutation presents the server error and reconciles the session.
    }
  })

  return (
    <Dialog
      open
      title="Удалить аккаунт?"
      description="Удаление необратимо. Контактные данные профиля будут обезличены, корзина удалена, а вход на всех устройствах завершён. Заказы и служебная история сохранятся у магазина."
      initialFocusRef={cancelRef}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
    >
      <form
        className="profile-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          if (busy || submittingRef.current) return
          submittingRef.current = true
          void submit(event).finally(() => {
            submittingRef.current = false
          })
        }}
      >
        <Input
          label="Текущий пароль"
          type={showPassword ? 'text' : 'password'}
          autoComplete="current-password"
          disabled={busy}
          error={errors.password?.message}
          {...register('password')}
        />
        <label className="profile-form__show-password">
          <input
            type="checkbox"
            checked={showPassword}
            disabled={busy}
            onChange={(event) => setShowPassword(event.target.checked)}
          />
          Показать пароль
        </label>
        {error != null && (
          <p className="profile-form__error" role="alert">
            {presentAccountDeletionError(error)}
          </p>
        )}
        <div className="profile-form__actions">
          <Button ref={cancelRef} variant="secondary" disabled={busy} onClick={onCancel}>
            Отмена
          </Button>
          <Button type="submit" variant="danger" loading={busy}>
            Удалить навсегда
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
