import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ReviewForm } from './ReviewForm'

describe('review draft form', () => {
  it.each([1, 2, 3, 4, 5] as const)(
    'submits the selected rating %i without requiring a comment',
    async (rating) => {
      const onSave = vi.fn().mockResolvedValue(undefined)
      render(<ReviewForm authorName="Анна" onSave={onSave} />)
      await userEvent.click(screen.getByRole('radio', { name: `${rating} из 5` }))
      await userEvent.click(screen.getByRole('button', { name: 'Опубликовать отзыв' }))
      expect(onSave).toHaveBeenCalledExactlyOnceWith({ rating, comment: null })
    },
  )
  it('requires a rating, links its error and focuses the first radio', async () => {
    render(<ReviewForm authorName="Анна" />)
    expect(screen.getByText(/Вместе с отзывом будет видно имя/)).toHaveTextContent('Анна')
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    const error = await screen.findByRole('alert')
    expect(error).toHaveTextContent('Выберите оценку от 1 до 5.')
    const radio = screen.getByRole('radio', { name: '1 из 5' })
    expect(radio).toHaveFocus()
    expect(radio).toHaveAttribute('aria-invalid', 'true')
    expect(radio.getAttribute('aria-describedby')).toContain(error.id)
  })
  it('selects a rating with the keyboard and previews a rating without text', async () => {
    render(<ReviewForm authorName="Анна" />)
    const user = userEvent.setup()
    await user.tab()
    expect(screen.getByRole('radio', { name: '1 из 5' })).toHaveFocus()
    await user.keyboard(' {ArrowRight}{ArrowRight}{ArrowRight}')
    expect(screen.getByRole('radio', { name: '4 из 5' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    const preview = await screen.findByRole('region', { name: 'Предпросмотр отзыва' })
    expect(within(preview).getByText('Оценка: 4 из 5')).toBeVisible()
    expect(preview.querySelector('.review-form__text')).toBeNull()
    expect(within(preview).getByRole('heading')).toHaveFocus()
    expect(screen.queryByText(/опубликован/i)).not.toBeInTheDocument()
  })
  it('allows 2000 emoji, rejects 2001 and keeps the typed text for correction', async () => {
    render(<ReviewForm authorName="Анна" />)
    await userEvent.click(screen.getByRole('radio', { name: '5 из 5' }))
    const comment = screen.getByRole('textbox', { name: 'Комментарий' })
    expect(comment).not.toHaveAttribute('maxlength')
    fireEvent.change(comment, { target: { value: '🍵'.repeat(2001) } })
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    expect(
      await screen.findByText('Комментарий может содержать не более 2000 символов.'),
    ).toBeVisible()
    expect(comment).toHaveValue('🍵'.repeat(2001))
    expect(comment).toHaveAttribute('aria-invalid', 'true')
    fireEvent.change(comment, { target: { value: '🍵'.repeat(2000) } })
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    expect(await screen.findByRole('region', { name: 'Предпросмотр отзыва' })).toBeVisible()
    expect(screen.getByText('2000 / 2000 символов после удаления пробелов по краям')).toBeVisible()
  })
  it('previews literal text, hides a stale preview on editing and preserves the draft', async () => {
    render(<ReviewForm authorName="Анна" />)
    await userEvent.click(screen.getByRole('radio', { name: '5 из 5' }))
    const comment = screen.getByRole('textbox', { name: 'Комментарий' })
    const literal = '<script>alert("чай")</script>\n**Текст**'
    fireEvent.change(comment, { target: { value: '  ' + literal + '  ' } })
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    const preview = await screen.findByRole('region', { name: 'Предпросмотр отзыва' })
    expect(preview.querySelector('.review-form__text')?.textContent).toBe(literal)
    expect(preview.querySelector('script, a')).toBeNull()
    await userEvent.click(within(preview).getByRole('button', { name: 'Вернуться к форме' }))
    expect(comment).toHaveValue('  ' + literal + '  ')
    expect(screen.getByRole('radio', { name: '5 из 5' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: 'Предпросмотр' }))
    await screen.findByRole('region', { name: 'Предпросмотр отзыва' })
    fireEvent.change(comment, { target: { value: 'Другой текст' } })
    expect(screen.queryByRole('region', { name: 'Предпросмотр отзыва' })).not.toBeInTheDocument()
  })
})
