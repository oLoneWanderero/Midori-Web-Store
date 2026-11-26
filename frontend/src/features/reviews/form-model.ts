import { z } from 'zod'
import type { ReviewRating } from '../../entities/review/model'
import {
  isUnicodeText,
  normalizeReviewText,
  reviewCreateBody,
} from '../../entities/review/validation'

export function reviewCommentLength(value: string) {
  return [...(normalizeReviewText(value) ?? '')].length
}

export const reviewFormSchema = z.object({
  rating: z.string().regex(/^[1-5]$/, 'Выберите оценку от 1 до 5.'),
  comment: z.string().superRefine((value, context) => {
    if (!isUnicodeText(value))
      context.addIssue({ code: 'custom', message: 'Комментарий содержит недопустимый символ.' })
    else if (reviewCommentLength(value) > 2000)
      context.addIssue({
        code: 'custom',
        message: 'Комментарий может содержать не более 2000 символов.',
      })
  }),
})

export type ReviewFormValues = z.infer<typeof reviewFormSchema>

export function reviewInputFromForm(values: ReviewFormValues) {
  const valid = reviewFormSchema.parse(values)
  return reviewCreateBody({ rating: Number(valid.rating) as ReviewRating, comment: valid.comment })
}
