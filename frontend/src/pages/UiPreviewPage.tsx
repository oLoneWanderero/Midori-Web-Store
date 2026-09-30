import { useRef, useState } from 'react'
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
} from '../shared/ui'
import './ui-preview.css'

export function UiPreviewPage() {
  const [overlay, setOverlay] = useState<'dialog' | 'drawer' | null>(null)
  const [name, setName] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [retried, setRetried] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  return (
    <div className="container container--narrow ui-preview">
      <h1>Компоненты интерфейса</h1>
      <section>
        <h2>Кнопки</h2>
        <div className="ui-preview__row">
          <Button onClick={() => setOverlay('dialog')}>Открыть диалог</Button>
          <Button variant="secondary" onClick={() => setOverlay('drawer')}>
            Открыть панель
          </Button>
          <Button disabled>Недоступно</Button>
          <Button loading>Сохранение</Button>
        </div>
      </section>
      <section>
        <h2>Поля формы</h2>
        <form
          className="ui-preview__stack"
          onSubmit={(event) => {
            event.preventDefault()
            setSubmitted(true)
            if (!name.trim()) nameRef.current?.focus()
          }}
          noValidate
        >
          <Input
            ref={nameRef}
            label="Имя"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              setSubmitted(false)
            }}
            autoComplete="given-name"
            required
            hint="Как к вам обращаться"
            error={submitted && !name.trim() ? 'Введите имя' : undefined}
          />
          <Textarea label="Комментарий" rows={4} hint="Необязательное поле" />
          <Select label="Сортировка" defaultValue="name">
            <option value="name">По названию</option>
            <option value="price">По цене</option>
          </Select>
          <Input label="Недоступное поле" disabled value="Пример значения" />
          <Button type="submit">Проверить форму</Button>
          {submitted && name.trim() && <p role="status">Форма заполнена</p>}
        </form>
      </section>
      <section className="ui-preview__stack">
        <h2>Состояния</h2>
        <LoadingState label="Загружаем товары…" />
        <EmptyState title="Ничего не найдено" description="Попробуйте изменить условия поиска." />
        {retried ? (
          <p role="status">Повторная попытка выполнена</p>
        ) : (
          <ErrorState onRetry={() => setRetried(true)} />
        )}
      </section>
      <Dialog
        title="Проверка данных"
        description="Проверьте введённые данные перед сохранением."
        open={overlay === 'dialog'}
        onOpenChange={(open) => {
          if (!open) setOverlay(null)
        }}
      >
        <div className="ui-preview__stack">
          <Input label="Комментарий" />
          <Button onClick={() => setOverlay(null)}>Готово</Button>
        </div>
      </Dialog>
      <Drawer
        title="Параметры"
        open={overlay === 'drawer'}
        onOpenChange={(open) => {
          if (!open) setOverlay(null)
        }}
      >
        <div className="ui-preview__stack">
          <Select label="Порядок" defaultValue="asc">
            <option value="asc">По возрастанию</option>
            <option value="desc">По убыванию</option>
          </Select>
          <Button onClick={() => setOverlay(null)}>Применить</Button>
        </div>
      </Drawer>
    </div>
  )
}
