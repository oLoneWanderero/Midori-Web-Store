import { useEffect, useState } from 'react'
import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router'
import { cartQuery, cartQueryKey } from '../entities/cart/model'
import type { Cart } from '../entities/cart/model'
import { currentUserQuery } from '../entities/user/model'
import type { CurrentUser } from '../entities/user/model'
import { clearAuthenticatedSession } from '../features/auth/session-cache'
import { CheckoutPreviewPanel } from '../features/checkout/CheckoutPreviewPanel'
import { CheckoutSubmitPanel } from '../features/checkout/CheckoutSubmitPanel'
import {
  checkoutContactDefaults,
  checkoutContactSchema,
  clearOrderAttempt,
  contactsFromOrderAttempt,
  ensureOrderAttempt,
  readOrderAttempt,
  saveOrderAttempt,
} from '../features/checkout/model'
import type {
  CheckoutContactServerErrors,
  CheckoutContactValues,
  OrderAttempt,
  OrderSubmissionIssue,
} from '../features/checkout/model'
import {
  Breadcrumbs,
  Button,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Textarea,
} from '../shared/ui'
import './checkout.css'
import '../entities/order/order-line.css'

const currency = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  maximumFractionDigits: 2,
})

function CheckoutContacts({
  user,
  accountUnavailable,
  review,
  editingDisabled,
  serverErrors,
  onReview,
  onEdit,
}: {
  user: CurrentUser | undefined
  accountUnavailable: boolean
  review: CheckoutContactValues | undefined
  editingDisabled: boolean
  serverErrors?: CheckoutContactServerErrors | undefined
  onReview: (contacts: CheckoutContactValues) => void
  onEdit: () => void
}) {
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<CheckoutContactValues>({
    resolver: zodResolver(checkoutContactSchema),
    defaultValues: checkoutContactDefaults(user),
  })
  const submit = handleSubmit(onReview)

  useEffect(() => {
    if (!serverErrors) return
    const entries = Object.entries(serverErrors) as [keyof CheckoutContactValues, string][]
    entries.forEach(([field, message], index) =>
      setError(field, { type: 'server', message }, { shouldFocus: index === 0 }),
    )
  }, [serverErrors, setError])

  if (review) {
    return (
      <section
        className="checkout-panel checkout-contact-review"
        aria-labelledby="checkout-contact-title"
      >
        <div className="checkout-panel__heading">
          <div>
            <p className="eyebrow">КОНТАКТЫ</p>
            <h2 id="checkout-contact-title">Контактные данные</h2>
          </div>
          <Button
            variant="ghost"
            disabled={editingDisabled}
            onClick={() => {
              reset(review)
              onEdit()
            }}
          >
            Изменить
          </Button>
        </div>
        <p className="checkout-contact-review__status" role="status">
          Контактные данные заполнены.
        </p>
        <dl>
          <div>
            <dt>Имя получателя</dt>
            <dd>{review.customer_name}</dd>
          </div>
          <div>
            <dt>Телефон</dt>
            <dd>{review.phone}</dd>
          </div>
          <div>
            <dt>Электронная почта</dt>
            <dd>{review.email || 'Не указана'}</dd>
          </div>
          <div>
            <dt>Комментарий</dt>
            <dd>{review.comment || 'Без комментария'}</dd>
          </div>
        </dl>
      </section>
    )
  }

  return (
    <section className="checkout-panel" aria-labelledby="checkout-contact-title">
      <div className="checkout-panel__heading">
        <div>
          <p className="eyebrow">КОНТАКТЫ</p>
          <h2 id="checkout-contact-title">Контактные данные</h2>
        </div>
      </div>
      {user ? (
        <p className="checkout-panel__notice">
          Имя и почта заполнены из профиля. Укажите номер телефона и проверьте данные.
        </p>
      ) : accountUnavailable ? (
        <p className="checkout-panel__notice">Укажите контакты для связи по заказу.</p>
      ) : (
        <p className="checkout-panel__notice">
          Заказ можно оформить без аккаунта.{' '}
          <Link to="/login" state={{ returnTo: '/checkout' }}>
            Войти
          </Link>
          , чтобы использовать данные профиля.
        </p>
      )}
      <form
        className="checkout-form"
        noValidate
        onSubmit={(event) => {
          void submit(event)
        }}
      >
        <Input
          label="Имя получателя"
          autoComplete="name"
          error={errors.customer_name?.message}
          {...register('customer_name')}
        />
        <Input
          label="Телефон"
          type="tel"
          autoComplete="tel"
          inputMode="tel"
          placeholder="+7 900 000-00-00"
          hint="Для связи по заказу."
          error={errors.phone?.message}
          {...register('phone')}
        />
        <Input
          label="Электронная почта (необязательно)"
          type="email"
          autoComplete="email"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          hint="На этот адрес можно будет отправить информацию о заказе."
          error={errors.email?.message}
          {...register('email')}
        />
        <Textarea
          label="Комментарий к заказу (необязательно)"
          rows={4}
          maxLength={500}
          hint="Например, когда вам удобнее принять звонок. До 500 символов."
          error={errors.comment?.message}
          {...register('comment')}
        />
        <Button className="checkout-form__submit" type="submit">
          Проверить контакты
        </Button>
      </form>
    </section>
  )
}

function CheckoutSubmissionNotice({ issue }: { issue: OrderSubmissionIssue }) {
  if (issue.kind === 'validation')
    return (
      <div className="checkout-submission-notice" role="alert">
        <h2>Проверьте контактные данные</h2>
        <p>Сервер не принял часть данных. Исправьте отмеченные поля и снова проверьте заказ.</p>
      </div>
    )
  if (issue.kind === 'cart-conflict')
    return (
      <div className="checkout-submission-notice" role="alert">
        <h2>Корзина изменилась</h2>
        <p>
          Цена, количество или наличие товара изменились во время оформления. Корзина обновляется;
          проверьте ее и подтвердите заказ заново.
        </p>
        <Link to="/cart">Открыть корзину</Link>
      </div>
    )
  if (issue.kind === 'idempotency-conflict')
    return (
      <div className="checkout-submission-notice" role="alert">
        <h2>Повторную отправку подтвердить не удалось</h2>
        <p>
          Подготовленная попытка больше не может быть использована. Проверьте заказ заново перед
          следующей отправкой.
        </p>
      </div>
    )
  return (
    <div className="checkout-submission-notice" role="alert">
      <h2>Сеанс оформления завершен</h2>
      <p>Данные прежнего сеанса больше не используются. Корзина загружается заново.</p>
    </div>
  )
}

function CheckoutConditions() {
  return (
    <section
      className="checkout-panel checkout-conditions"
      aria-labelledby="checkout-conditions-title"
    >
      <p className="eyebrow">ПОЛУЧЕНИЕ</p>
      <h2 id="checkout-conditions-title">Получение и оплата</h2>
      <dl>
        <div>
          <dt>Способ получения</dt>
          <dd>Самовывоз из магазина</dd>
        </div>
        <div>
          <dt>Оплата</dt>
          <dd>В магазине при получении</dd>
        </div>
      </dl>
      <p>Перед оформлением итог и доступность товаров будут проверены по актуальным данным.</p>
      <Link to="/pickup">Как получить заказ</Link>
    </section>
  )
}

function CheckoutSummary({ cart, locked = false }: { cart: Cart; locked?: boolean }) {
  return (
    <aside className="checkout-summary" aria-labelledby="checkout-summary-title">
      <div className="checkout-summary__heading">
        <h2 id="checkout-summary-title">Ваш заказ</h2>
        {locked ? <span>Зафиксировано</span> : <Link to="/cart">Изменить</Link>}
      </div>
      <ul aria-label="Состав заказа">
        {cart.items.map((item) => (
          <li className="order-line" key={item.sku_id}>
            <div>
              <Link to={`/products/${item.product_slug}`}>{item.name}</Link>
              <p>
                {item.quantity} шт. × {currency.format(Number(item.unit_price))}
              </p>
            </div>
            <p>{currency.format(Number(item.line_total))}</p>
          </li>
        ))}
      </ul>
      <div className="order-total-line checkout-summary__total">
        <span>Итого</span>
        <strong>{currency.format(Number(cart.total))}</strong>
      </div>
      <p className="checkout-summary__quantity">{cart.total_quantity} шт.</p>
    </aside>
  )
}

export function CheckoutPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const cart = useQuery(cartQuery)
  const currentUser = useQuery(currentUserQuery)
  let storage: Storage | undefined
  try {
    storage = window.sessionStorage
  } catch {
    storage = undefined
  }
  const [restoredAttempt] = useState(() => readOrderAttempt(storage))
  const [contacts, setContacts] = useState<CheckoutContactValues | undefined>(() =>
    restoredAttempt?.status === 'unknown' ? contactsFromOrderAttempt(restoredAttempt) : undefined,
  )
  const [preview, setPreview] = useState<Cart>()
  const [previewPending, setPreviewPending] = useState(false)
  const [orderAttempt, setOrderAttempt] = useState<OrderAttempt | undefined>(() =>
    restoredAttempt?.status === 'unknown' ? restoredAttempt : undefined,
  )
  const [submissionLocked, setSubmissionLocked] = useState(false)
  const [submissionIssue, setSubmissionIssue] = useState<OrderSubmissionIssue>()
  const [serverContactErrors, setServerContactErrors] = useState<CheckoutContactServerErrors>()
  const loading = cart.isPending || (!cart.isError && currentUser.isPending)
  const unknownResult = orderAttempt?.status === 'unknown'

  const discardOrderAttempt = () => {
    setOrderAttempt(undefined)
    clearOrderAttempt(storage)
  }

  const handlePreview = (nextPreview: Cart, confirmed: boolean) => {
    setSubmissionIssue(undefined)
    setPreview(nextPreview)
    if (!confirmed || !contacts) {
      discardOrderAttempt()
      return
    }
    const nextAttempt = ensureOrderAttempt(
      orderAttempt ?? readOrderAttempt(storage),
      currentUser.data?.id ?? null,
      contacts,
      nextPreview,
    )
    saveOrderAttempt(storage, nextAttempt)
    setOrderAttempt(nextAttempt)
  }

  const handleSubmissionIssue = (issue: OrderSubmissionIssue) => {
    const authenticatedAttempt =
      orderAttempt?.owner_id !== null && orderAttempt?.owner_id !== undefined
    discardOrderAttempt()
    setPreview(undefined)
    setSubmissionLocked(false)

    if (issue.kind === 'session-expired' && authenticatedAttempt) {
      clearAuthenticatedSession(queryClient)
      navigate('/login', { replace: true, state: { returnTo: '/checkout', reason: 'expired' } })
      return
    }

    setSubmissionIssue(issue)
    if (issue.kind === 'validation') {
      setContacts(undefined)
      setServerContactErrors(issue.fieldErrors)
      return
    }
    if (issue.kind === 'cart-conflict') {
      setContacts(undefined)
      void cart.refetch()
      return
    }
    if (issue.kind === 'idempotency-conflict') setContacts(undefined)
    if (issue.kind === 'session-expired') {
      setContacts(undefined)
      queryClient.removeQueries({ queryKey: cartQueryKey, exact: true })
      void queryClient.fetchQuery({ ...cartQuery, staleTime: 0 }).catch(() => undefined)
    }
  }

  return (
    <div className="container checkout-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Корзина', to: '/cart' },
          { label: 'Оформление заказа' },
        ]}
      />
      <header className="checkout-page__heading">
        <p className="eyebrow">ПРЕДВАРИТЕЛЬНЫЙ ЗАКАЗ</p>
        <h1>Оформление заказа</h1>
        <p>Проверьте товары и оставьте контакты для связи.</p>
      </header>
      {submissionIssue && <CheckoutSubmissionNotice issue={submissionIssue} />}
      {unknownResult && contacts && (
        <div className="checkout-layout checkout-layout--single">
          <div className="checkout-main">
            <CheckoutContacts
              user={undefined}
              accountUnavailable={false}
              review={contacts}
              editingDisabled
              onReview={setContacts}
              onEdit={() => undefined}
            />
            <CheckoutSubmitPanel
              attempt={orderAttempt}
              onAttemptChange={setOrderAttempt}
              onLockedChange={setSubmissionLocked}
              onIssue={handleSubmissionIssue}
            />
            <CheckoutConditions />
          </div>
        </div>
      )}
      {!unknownResult && loading && (
        <div className="checkout-page__state">
          <LoadingState label="Подготавливаем заказ…" />
        </div>
      )}
      {!unknownResult && !loading && cart.isError && (
        <div className="checkout-page__state">
          <ErrorState
            title="Не удалось загрузить корзину"
            description="Проверьте соединение и попробуйте ещё раз."
            onRetry={() => {
              void cart.refetch()
            }}
            retrying={cart.isFetching}
          />
        </div>
      )}
      {!unknownResult && !loading && !cart.isError && cart.data?.items.length === 0 && (
        <EmptyState
          title="Корзина пуста"
          description="Добавьте товары, прежде чем переходить к оформлению."
          action={
            <Link className="ui-button ui-button--primary" to="/catalog">
              Перейти в каталог
            </Link>
          }
        />
      )}
      {!unknownResult &&
        !loading &&
        !cart.isError &&
        cart.data &&
        cart.data.items.length > 0 &&
        cart.data.items.some((item) => !item.available) && (
          <div className="checkout-layout">
            <div className="checkout-main">
              <ErrorState
                title="Проверьте корзину"
                description="В заказе есть недоступные товары. Удалите их или выберите другие товары."
              />
              <Link className="ui-button ui-button--secondary checkout-back-to-cart" to="/cart">
                Вернуться в корзину
              </Link>
              <CheckoutConditions />
            </div>
            <CheckoutSummary cart={cart.data} />
          </div>
        )}
      {!unknownResult &&
        !loading &&
        !cart.isError &&
        cart.data &&
        cart.data.items.length > 0 &&
        cart.data.items.every((item) => item.available) && (
          <div className="checkout-layout">
            <div className="checkout-main">
              {currentUser.isError && (
                <p className="checkout-account-warning" role="alert">
                  Не удалось загрузить данные аккаунта. Заполните контакты вручную.
                </p>
              )}
              <CheckoutContacts
                user={currentUser.data ?? undefined}
                accountUnavailable={currentUser.isError}
                review={contacts}
                editingDisabled={previewPending || submissionLocked}
                serverErrors={serverContactErrors}
                onReview={(values) => {
                  setContacts(values)
                  setPreview(undefined)
                  setSubmissionIssue(undefined)
                  setServerContactErrors(undefined)
                }}
                onEdit={() => {
                  setContacts(undefined)
                  setPreview(undefined)
                  setSubmissionIssue(undefined)
                  setServerContactErrors(undefined)
                  discardOrderAttempt()
                }}
              />
              {contacts && (
                <CheckoutPreviewPanel
                  cart={cart.data}
                  attemptPrepared={Boolean(orderAttempt)}
                  locked={submissionLocked}
                  onPreviewChange={handlePreview}
                  onPendingChange={setPreviewPending}
                />
              )}
              {orderAttempt && (
                <CheckoutSubmitPanel
                  attempt={orderAttempt}
                  onAttemptChange={setOrderAttempt}
                  onLockedChange={setSubmissionLocked}
                  onIssue={handleSubmissionIssue}
                />
              )}
              <CheckoutConditions />
            </div>
            <CheckoutSummary cart={preview ?? cart.data} locked={submissionLocked} />
          </div>
        )}
    </div>
  )
}
