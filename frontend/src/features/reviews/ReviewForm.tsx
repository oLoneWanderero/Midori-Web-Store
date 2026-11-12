import { useEffect, useId, useRef, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import type { ReviewCreateInput } from '../../entities/review/model'
import { Button, Textarea } from '../../shared/ui'
import { reviewCommentLength, reviewFormSchema, reviewInputFromForm } from './form-model'
import type { ReviewFormValues } from './form-model'
import './review-form.css'

type Preview = { source: ReviewFormValues; input: ReviewCreateInput }

export function ReviewForm({
  authorName,
  initialValues,
  title = 'Ваш отзыв',
  onCancel,
}: {
  authorName: string
  initialValues?: ReviewCreateInput
  title?: string
  onCancel?: () => void
}) {
  const id = useId()
  const [preview, setPreview] = useState<Preview | null>(null)
  const previewTitle = useRef<HTMLHeadingElement>(null)
  const {
    register,
    control,
    handleSubmit,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<ReviewFormValues>({
    resolver: zodResolver(reviewFormSchema),
    defaultValues: {
      rating: initialValues ? String(initialValues.rating) : '',
      comment: initialValues?.comment ?? '',
    },
  })
  const rating = useWatch({ control, name: 'rating' }) ?? ''
  const comment = useWatch({ control, name: 'comment' }) ?? ''
  const length = reviewCommentLength(comment)
  const currentPreview =
    preview?.source.rating === rating && preview.source.comment === comment ? preview.input : null
  const submit = handleSubmit((values) =>
    setPreview({ source: { ...values }, input: reviewInputFromForm(values) }),
  )

  useEffect(() => {
    if (preview) previewTitle.current?.focus()
  }, [preview])

  return (
    <section className="review-form" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>{title}</h3>
      <p className="review-form__notice">
        Вместе с отзывом будет видно имя из профиля: <strong>{authorName}</strong>.
      </p>
      <form
        noValidate
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <fieldset className="review-form__rating">
          <legend>Ваша оценка</legend>
          <p id={`${id}-rating-hint`} className="review-form__hint">
            От 1 до 5. Оценка обязательна.
          </p>
          <div className="review-form__choices">
            {[1, 2, 3, 4, 5].map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  value={value}
                  required
                  aria-label={`${value} из 5`}
                  aria-invalid={!!errors.rating}
                  aria-describedby={`${id}-rating-hint${errors.rating ? ` ${id}-rating-error` : ''}`}
                  {...register('rating')}
                />
                <span aria-hidden="true">{value}</span>
              </label>
            ))}
          </div>
          {errors.rating && (
            <p id={`${id}-rating-error`} className="review-form__error" role="alert">
              {errors.rating.message}
            </p>
          )}
        </fieldset>
        <Textarea
          label="Комментарий"
          rows={5}
          hint="Необязательно. До 2000 символов; переводы строк сохраняются."
          error={errors.comment?.message}
          aria-describedby={`${id}-count`}
          {...register('comment')}
        />
        <p
          id={`${id}-count`}
          className={`review-form__count${length > 2000 ? ' review-form__error' : ''}`}
        >
          {length} / 2000 символов после удаления пробелов по краям
        </p>
        <div className="review-form__actions">
          <Button type="submit" variant="secondary" loading={isSubmitting}>
            Предпросмотр
          </Button>
          {onCancel && (
            <Button variant="ghost" onClick={onCancel}>
              Отменить изменения
            </Button>
          )}
        </div>
      </form>
      {currentPreview && (
        <section className="review-form__preview" aria-labelledby={`${id}-preview-title`}>
          <h4 id={`${id}-preview-title`} ref={previewTitle} tabIndex={-1}>
            Предпросмотр отзыва
          </h4>
          <p>
            <strong>{authorName}</strong>
          </p>
          <p>Оценка: {currentPreview.rating} из 5</p>
          {currentPreview.comment !== null && (
            <p className="review-form__text">{currentPreview.comment}</p>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              setPreview(null)
              setFocus('rating')
            }}
          >
            Вернуться к форме
          </Button>
        </section>
      )}
    </section>
  )
}
