import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useSearchParams } from 'react-router'
import {
  changeStaffBrandState,
  deleteStaffBrand,
  saveStaffBrand,
  staffBrandsKey,
  staffBrandsQuery,
} from '../entities/admin/catalog'
import type { StaffBrand } from '../entities/admin/catalog'
import { brandFormSchema, managementError } from '../features/admin/management-forms'
import type { BrandFormValues } from '../features/admin/management-forms'
import { ReferenceActionDialog } from '../features/admin/ReferenceActionDialog'
import type { ReferenceCommand } from '../features/admin/ReferenceActionDialog'
import { Breadcrumbs, Button, EmptyState, ErrorState, Input, LoadingState } from '../shared/ui'
import './management.css'

const pageSize = 10
const readPage = (value: string | null) => (value && /^[1-9]\d*$/.test(value) ? Number(value) : 1)
function brandsUrl(page: number, query = '') {
  const value = new URLSearchParams({
    ...(query ? { q: query } : {}),
    ...(page > 1 ? { page: String(page) } : {}),
  }).toString()
  return value ? `?${value}` : ''
}

function BrandForm({
  item,
  onDone,
  onCancel,
}: {
  item: StaffBrand | undefined
  onDone: () => void
  onCancel: () => void
}) {
  const queryClient = useQueryClient()
  const form = useForm<BrandFormValues>({
    resolver: zodResolver(brandFormSchema),
    defaultValues: { name: item?.name ?? '', slug: item?.slug ?? '' },
  })
  const save = useMutation({
    mutationFn: (values: BrandFormValues) =>
      saveStaffBrand({ name: values.name.trim(), slug: values.slug.trim() }, item?.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: staffBrandsKey })
      void queryClient.invalidateQueries({ queryKey: ['private', 'staff', 'products', 'options'] })
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'filters'] })
      onDone()
    },
  })
  return (
    <form
      className="management-form"
      onSubmit={form.handleSubmit((values) => {
        save.reset()
        save.mutate(values)
      })}
      noValidate
    >
      <h2>{item ? 'Редактирование бренда' : 'Новый бренд'}</h2>
      {save.error && (
        <p className="management-alert management-alert--error" role="alert">
          {managementError(save.error)}
        </p>
      )}
      <div className="management-form__grid">
        <Input
          label="Название"
          error={form.formState.errors.name?.message}
          {...form.register('name')}
        />
        <Input
          label="Адрес бренда"
          hint="Например: aki-care"
          error={form.formState.errors.slug?.message}
          {...form.register('slug')}
        />
      </div>
      <div className="management-form__actions">
        <Button type="submit" loading={save.isPending}>
          {item ? 'Сохранить бренд' : 'Создать бренд'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={save.isPending}>
          Отмена
        </Button>
      </div>
    </form>
  )
}

export function StaffBrandsPage() {
  const [params, setParams] = useSearchParams()
  const page = readPage(params.get('page'))
  const query = (params.get('q') ?? '').trim().slice(0, 120)
  const brands = useQuery(staffBrandsQuery(page, query, pageSize))
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<StaffBrand>()
  const [pending, setPending] = useState<{ item: StaffBrand; command: ReferenceCommand }>()
  const [commandError, setCommandError] = useState<string>()
  const outOfRange = Boolean(
    brands.data && brands.data.total > 0 && brands.data.items.length === 0 && page > 1,
  )
  useEffect(() => {
    if (outOfRange) setParams(brandsUrl(1, query).replace(/^\?/, ''), { replace: true })
  }, [outOfRange, query, setParams])
  const stateMutation = useMutation({
    mutationFn: async ({ item, command }: { item: StaffBrand; command: ReferenceCommand }) => {
      if (command === 'delete') await deleteStaffBrand(item.id)
      else await changeStaffBrandState(item.id, command)
    },
    onSuccess: (_, { item, command }) => {
      if (command === 'delete' && editing?.id === item.id) setEditing(undefined)
      setPending(undefined)
      setCommandError(undefined)
      void queryClient.invalidateQueries({ queryKey: staffBrandsKey })
      void queryClient.invalidateQueries({ queryKey: ['private', 'staff', 'products', 'options'] })
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'filters'] })
    },
    onError: (error) => {
      setPending(undefined)
      setCommandError(managementError(error))
    },
  })
  return (
    <div className="container management-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Ассортимент', to: '/staff/products' },
          { label: 'Бренды' },
        ]}
      />
      <header className="management-heading">
        <div>
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>Бренды</h1>
          <p>Справочник брендов для карточек товара и фильтров каталога.</p>
        </div>
        <Button
          onClick={() => {
            setCreating(true)
            setEditing(undefined)
          }}
        >
          Добавить бренд
        </Button>
      </header>
      {commandError && (
        <p className="management-alert management-alert--error" role="alert">
          {commandError}
        </p>
      )}
      {(creating || editing) && (
        <BrandForm
          key={editing?.id ?? 'new'}
          item={editing}
          onDone={() => {
            setCreating(false)
            setEditing(undefined)
          }}
          onCancel={() => {
            setCreating(false)
            setEditing(undefined)
          }}
        />
      )}
      <form
        className="management-search"
        role="search"
        onSubmit={(event) => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          setParams(
            brandsUrl(
              1,
              String(data.get('q') ?? '')
                .trim()
                .slice(0, 120),
            ).replace(/^\?/, ''),
          )
        }}
      >
        <Input label="Поиск по названию или адресу" name="q" defaultValue={query} maxLength={120} />
        <button className="ui-button ui-button--secondary" type="submit">
          Найти
        </button>
      </form>
      {brands.isPending || outOfRange ? (
        <LoadingState label="Загружаем бренды…" />
      ) : !brands.data ? (
        <ErrorState
          title="Не удалось загрузить бренды"
          onRetry={() => {
            void brands.refetch()
          }}
          retrying={brands.isFetching}
        />
      ) : brands.data.total === 0 ? (
        <EmptyState
          title="Бренды не найдены"
          description={query ? 'Измените поисковый запрос.' : 'Создайте первый бренд.'}
        />
      ) : (
        <>
          <section className="management-list" aria-label="Бренды магазина">
            {brands.data.items.map((item) => (
              <article className="management-row" key={item.id}>
                <div>
                  <p className="eyebrow">{item.slug}</p>
                  <h2>{item.name}</h2>
                </div>
                <dl>
                  <div>
                    <dt>Товаров</dt>
                    <dd>{item.product_count}</dd>
                  </div>
                </dl>
                <span
                  className={`management-status ${item.is_active ? 'management-status--active' : ''}`}
                >
                  {item.is_active ? 'Активен' : 'В архиве'}
                </span>
                <div className="management-row__actions">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setCreating(false)
                      setEditing(item)
                    }}
                  >
                    Изменить
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setCommandError(undefined)
                      setPending({ item, command: item.is_active ? 'archive' : 'restore' })
                    }}
                  >
                    {item.is_active ? 'В архив' : 'Восстановить'}
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      setCommandError(undefined)
                      setPending({ item, command: 'delete' })
                    }}
                  >
                    Удалить
                  </Button>
                </div>
              </article>
            ))}
          </section>
          <nav className="management-pagination" aria-label="Страницы брендов">
            {page > 1 ? (
              <Link className="ui-button ui-button--secondary" to={brandsUrl(page - 1, query)}>
                Предыдущая
              </Link>
            ) : (
              <span />
            )}
            <span>Страница {page}</span>
            {page * pageSize < brands.data.total ? (
              <Link className="ui-button ui-button--secondary" to={brandsUrl(page + 1, query)}>
                Следующая
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </>
      )}
      <ReferenceActionDialog
        kind="brand"
        pending={pending}
        busy={stateMutation.isPending}
        onCancel={() => setPending(undefined)}
        onConfirm={() => {
          if (pending) stateMutation.mutate(pending)
        }}
      />
    </div>
  )
}
