import { createRef, StrictMode, useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Button,
  Dialog,
  Drawer,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Select,
  Textarea,
} from './index'

describe('shared controls', () => {
  it('does not submit implicitly and blocks repeated clicks while loading', async () => {
    const submit = vi.fn((event: React.FormEvent) => event.preventDefault())
    const click = vi.fn()
    const { rerender } = render(
      <form onSubmit={submit}>
        <Button onClick={click}>Сохранить</Button>
      </form>,
    )
    await userEvent.click(screen.getByRole('button'))
    expect(click).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()
    rerender(
      <form onSubmit={submit}>
        <Button type="submit" loading onClick={click}>
          Сохранить
        </Button>
      </form>,
    )
    await userEvent.click(screen.getByRole('button'))
    expect(click).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByRole('button')).toHaveAttribute('aria-busy', 'true')
  })

  it('associates labels, hints and errors while preserving external descriptions and refs', async () => {
    const ref = createRef<HTMLInputElement>()
    const { rerender } = render(
      <>
        <p id="external">Обязательное поле</p>
        <Input
          ref={ref}
          label="Имя"
          hint="Как к вам обращаться"
          error="Введите имя"
          aria-describedby="external"
        />
      </>,
    )
    const input = screen.getByRole('textbox', { name: 'Имя' })
    expect(ref.current).toBe(input)
    expect(input).toHaveAccessibleDescription('Обязательное поле Как к вам обращаться Введите имя')
    expect(input).toBeInvalid()
    await userEvent.type(input, 'Анна')
    expect(input).toHaveValue('Анна')
    rerender(<Input ref={ref} label="Имя" hint="Как к вам обращаться" />)
    expect(screen.getByRole('textbox')).not.toHaveAttribute('aria-invalid')
    expect(screen.getByRole('textbox')).toHaveAccessibleDescription('Как к вам обращаться')
  })

  it('keeps field ids unique and supports native select changes and disabled fields', async () => {
    render(
      <>
        <Input label="Имя" />
        <Input label="Фамилия" disabled />
        <Select label="Порядок" defaultValue="asc">
          <option value="asc">По возрастанию</option>
          <option value="desc">По убыванию</option>
        </Select>
        <Textarea label="Комментарий" hint="Необязательное поле" />
      </>,
    )
    expect(screen.getByLabelText('Имя').id).not.toBe(screen.getByLabelText('Фамилия').id)
    expect(screen.getByLabelText('Фамилия')).toBeDisabled()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Порядок' }), 'desc')
    expect(screen.getByRole('combobox')).toHaveValue('desc')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Комментарий' }),
      'Позвоните перед выдачей',
    )
    expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveValue(
      'Позвоните перед выдачей',
    )
    expect(screen.getByRole('textbox', { name: 'Комментарий' })).toHaveAccessibleDescription(
      'Необязательное поле',
    )
  })

  it('announces loading and errors and invokes retry only when available', async () => {
    const retry = vi.fn()
    const { rerender } = render(
      <>
        <LoadingState />
        <EmptyState title="Ничего не найдено" />
        <ErrorState onRetry={retry} />
      </>,
    )
    expect(screen.getByRole('status')).toHaveTextContent('Загрузка')
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить данные')
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(retry).toHaveBeenCalledTimes(1)
    rerender(<ErrorState onRetry={retry} retrying />)
    await userEvent.click(screen.getByRole('button'))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

describe('modal lifecycle', () => {
  const originalShowModal = Object.getOwnPropertyDescriptor(
    HTMLDialogElement.prototype,
    'showModal',
  )
  const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close')
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
      {} as DOMRect,
    ] as unknown as DOMRectList)
    // jsdom does not implement native dialog lifecycle or focus management.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = true
      },
    })
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.open = false
      },
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    if (originalShowModal)
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', originalShowModal)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, 'close', originalClose)
    else Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })

  it('closes on cancellation, restores scroll and focus, and can reopen in StrictMode', async () => {
    function Example() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <Button onClick={() => setOpen(true)}>Открыть</Button>
          <Dialog
            title="Подтверждение"
            description="Проверьте данные"
            open={open}
            onOpenChange={setOpen}
          >
            <Input label="Комментарий" />
          </Dialog>
        </>
      )
    }
    render(
      <StrictMode>
        <Example />
      </StrictMode>,
    )
    const trigger = screen.getByRole('button', { name: 'Открыть' })
    await userEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Подтверждение' })).toHaveAccessibleDescription(
      'Проверьте данные',
    )
    expect(document.body.style.overflow).toBe('hidden')
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { bubbles: false, cancelable: true }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    expect(trigger).toHaveFocus()
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('preserves scroll locking until all open overlays unmount', () => {
    document.body.style.overflow = 'scroll'
    const { rerender, unmount } = render(
      <>
        <Dialog open title="Диалог" onOpenChange={vi.fn()}>
          Текст
        </Dialog>
        <Drawer open title="Панель" onOpenChange={vi.fn()}>
          Текст
        </Drawer>
      </>,
    )
    rerender(
      <>
        <Dialog open={false} title="Диалог" onOpenChange={vi.fn()}>
          Текст
        </Dialog>
        <Drawer open title="Панель" onOpenChange={vi.fn()}>
          Текст
        </Drawer>
      </>,
    )
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body.style.overflow).toBe('scroll')
    document.body.style.overflow = ''
  })

  it('moves initial focus to the supplied safe action', () => {
    const safeActionRef = createRef<HTMLButtonElement>()
    render(
      <Dialog open title="Опасное действие" onOpenChange={vi.fn()} initialFocusRef={safeActionRef}>
        <Button ref={safeActionRef}>Отмена</Button>
        <Button>Продолжить</Button>
      </Dialog>,
    )
    expect(screen.getByRole('button', { name: 'Отмена' })).toHaveFocus()
  })

  it('returns focus to a visible fallback when the opening button becomes hidden', async () => {
    const fallbackRef = createRef<HTMLAnchorElement>()
    function Example({ open }: { open: boolean }) {
      return (
        <>
          <Button>Меню</Button>
          <a ref={fallbackRef} href="/">
            Главная
          </a>
          <Drawer open={open} title="Меню" onOpenChange={vi.fn()} fallbackFocusRef={fallbackRef}>
            Навигация
          </Drawer>
        </>
      )
    }
    const { rerender } = render(<Example open={false} />)
    const trigger = screen.getByRole('button', { name: 'Меню' })
    await userEvent.click(trigger)
    rerender(<Example open />)
    Object.defineProperty(trigger, 'getClientRects', { configurable: true, value: () => [] })
    rerender(<Example open={false} />)
    expect(screen.getByRole('link', { name: 'Главная' })).toHaveFocus()
    expect(document.body.style.overflow).toBe('')
  })
})
