import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import {
  adminCategoriesKey,
  adminCategoriesQuery,
  buildAdminCategoryTree,
  changeAdminCategoryState,
  saveAdminCategory,
} from '../entities/admin/catalog'
import type { AdminCategory, AdminCategoryNode } from '../entities/admin/catalog'
import { categoryFormSchema, managementError } from '../features/admin/management-forms'
import type { CategoryFormValues } from '../features/admin/management-forms'
import {
  Breadcrumbs,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  Select,
  Textarea,
} from '../shared/ui'
import './management.css'

function descendantIds(categories: AdminCategory[], id: number) {
  const result = new Set<number>()
  const pending = [id]
  while (pending.length) {
    const parent = pending.pop()!
    for (const item of categories)
      if (item.parent_id === parent && !result.has(item.id)) {
        result.add(item.id)
        pending.push(item.id)
      }
  }
  return result
}

function CategoryForm({
  item,
  categories,
  onDone,
  onCancel,
}: {
  item: AdminCategory | undefined
  categories: AdminCategory[]
  onDone: () => void
  onCancel: () => void
}) {
  const queryClient = useQueryClient()
  const form = useForm<CategoryFormValues>({
    resolver: zodResolver(categoryFormSchema),
    defaultValues: {
      name: item?.name ?? '',
      slug: item?.slug ?? '',
      description: item?.description ?? '',
      parent_id: item?.parent_id ? String(item.parent_id) : '',
    },
  })
  const save = useMutation({
    mutationFn: (values: CategoryFormValues) =>
      saveAdminCategory(
        {
          name: values.name.trim(),
          slug: values.slug.trim(),
          description: values.description.trim() || null,
          parent_id: values.parent_id ? Number(values.parent_id) : null,
        },
        item?.id,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: adminCategoriesKey })
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'categories'] })
      void queryClient.invalidateQueries({ queryKey: ['private', 'staff', 'products', 'options'] })
      onDone()
    },
  })
  const unavailableParents = item ? descendantIds(categories, item.id) : new Set<number>()
  if (item) unavailableParents.add(item.id)
  return (
    <form
      className="management-form"
      onSubmit={form.handleSubmit((values) => {
        save.reset()
        save.mutate(values)
      })}
      noValidate
    >
      <h2>{item ? 'Редактирование категории' : 'Новая категория'}</h2>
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
          label="Адрес категории"
          hint="Например: skin-care"
          error={form.formState.errors.slug?.message}
          {...form.register('slug')}
        />
      </div>
      <Select
        label="Родительская категория"
        error={form.formState.errors.parent_id?.message}
        {...form.register('parent_id')}
      >
        <option value="">Корневой раздел</option>
        {categories.map((category) => (
          <option
            key={category.id}
            value={category.id}
            disabled={!category.is_active || unavailableParents.has(category.id)}
          >
            {category.name}
            {category.is_active ? '' : ' — в архиве'}
          </option>
        ))}
      </Select>
      <Textarea
        label="Описание"
        rows={3}
        error={form.formState.errors.description?.message}
        {...form.register('description')}
      />
      <div className="management-form__actions">
        <Button type="submit" loading={save.isPending}>
          {item ? 'Сохранить категорию' : 'Создать категорию'}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={save.isPending}>
          Отмена
        </Button>
      </div>
    </form>
  )
}

function CategoryRows({
  nodes,
  depth,
  editingId,
  onEdit,
  onState,
}: {
  nodes: AdminCategoryNode[]
  depth: number
  editingId: number | undefined
  onEdit: (id: number) => void
  onState: (item: AdminCategory, command: 'archive' | 'restore') => void
}) {
  return (
    <>
      {nodes.map((item) => (
        <div key={item.id} className="management-tree__branch">
          <article
            className="management-row management-category-row"
            style={{ '--category-depth': depth } as CSSProperties}
          >
            <div>
              <p className="eyebrow">{item.slug}</p>
              <h2>{item.name}</h2>
              <p>{item.description || 'Без описания'}</p>
            </div>
            <dl>
              <div>
                <dt>Товаров</dt>
                <dd>{item.product_count}</dd>
              </div>
              <div>
                <dt>Подразделов</dt>
                <dd>{item.active_children_count}</dd>
              </div>
            </dl>
            <span
              className={`management-status ${item.is_active ? 'management-status--active' : ''}`}
            >
              {item.is_active ? 'Активна' : 'В архиве'}
            </span>
            <div className="management-row__actions">
              <Button
                variant="secondary"
                onClick={() => onEdit(item.id)}
                disabled={editingId === item.id}
              >
                Изменить
              </Button>
              <Button
                variant="ghost"
                onClick={() => onState(item, item.is_active ? 'archive' : 'restore')}
              >
                {item.is_active ? 'В архив' : 'Восстановить'}
              </Button>
            </div>
          </article>
          {item.children.length > 0 && (
            <CategoryRows
              nodes={item.children}
              depth={depth + 1}
              editingId={editingId}
              onEdit={onEdit}
              onState={onState}
            />
          )}
        </div>
      ))}
    </>
  )
}

export function AdminCategoriesPage() {
  const categories = useQuery(adminCategoriesQuery)
  const queryClient = useQueryClient()
  const [creating, setCreating] = useState(false)
  const [editingId, setEditingId] = useState<number>()
  const [pendingState, setPendingState] = useState<{
    item: AdminCategory
    command: 'archive' | 'restore'
  }>()
  const [commandError, setCommandError] = useState<string>()
  const confirmRef = useRef<HTMLButtonElement>(null)
  const stateMutation = useMutation({
    mutationFn: ({ item, command }: { item: AdminCategory; command: 'archive' | 'restore' }) =>
      changeAdminCategoryState(item.id, command),
    onSuccess: () => {
      setPendingState(undefined)
      setCommandError(undefined)
      void queryClient.invalidateQueries({ queryKey: adminCategoriesKey })
      void queryClient.invalidateQueries({ queryKey: ['catalog', 'categories'] })
      void queryClient.invalidateQueries({ queryKey: ['private', 'staff', 'products', 'options'] })
    },
    onError: (error) => {
      setPendingState(undefined)
      setCommandError(managementError(error))
    },
  })
  const tree = useMemo(
    () => (categories.data ? buildAdminCategoryTree(categories.data) : []),
    [categories.data],
  )
  const editing = categories.data?.find((item) => item.id === editingId)
  return (
    <div className="container management-page">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Администрирование', to: '/admin' },
          { label: 'Категории' },
        ]}
      />
      <header className="management-heading">
        <div>
          <p className="eyebrow">АДМИНИСТРИРОВАНИЕ</p>
          <h1>Категории</h1>
          <p>Дерево разделов публичного каталога.</p>
        </div>
        <Button
          onClick={() => {
            setCreating(true)
            setEditingId(undefined)
          }}
        >
          Добавить категорию
        </Button>
      </header>
      {commandError && (
        <p className="management-alert management-alert--error" role="alert">
          {commandError}
        </p>
      )}
      {categories.isPending ? (
        <LoadingState label="Загружаем категории…" />
      ) : !categories.data ? (
        <ErrorState
          title="Не удалось загрузить категории"
          onRetry={() => {
            void categories.refetch()
          }}
          retrying={categories.isFetching}
        />
      ) : (
        <>
          {(creating || editing) && (
            <CategoryForm
              key={editing?.id ?? 'new'}
              item={editing}
              categories={categories.data}
              onDone={() => {
                setCreating(false)
                setEditingId(undefined)
              }}
              onCancel={() => {
                setCreating(false)
                setEditingId(undefined)
              }}
            />
          )}
          {tree.length === 0 ? (
            <EmptyState title="Категорий пока нет" description="Создайте первый корневой раздел." />
          ) : (
            <section className="management-tree" aria-label="Дерево категорий">
              <CategoryRows
                nodes={tree}
                depth={0}
                editingId={editingId}
                onEdit={(id) => {
                  setCreating(false)
                  setEditingId(id)
                  window.scrollTo({ top: 0, behavior: 'smooth' })
                }}
                onState={(item, command) => {
                  setCommandError(undefined)
                  setPendingState({ item, command })
                }}
              />
            </section>
          )}
        </>
      )}
      <Dialog
        open={Boolean(pendingState)}
        onOpenChange={(open) => {
          if (!open && !stateMutation.isPending) setPendingState(undefined)
        }}
        title={
          pendingState?.command === 'archive'
            ? 'Архивировать категорию?'
            : 'Восстановить категорию?'
        }
        description={
          pendingState?.command === 'archive'
            ? 'Категория исчезнет из публичного каталога. Сначала перенесите или архивируйте её товары и подразделы.'
            : 'Категория снова станет доступна для использования.'
        }
        initialFocusRef={confirmRef}
      >
        <div className="management-dialog-actions">
          <Button
            ref={confirmRef}
            loading={stateMutation.isPending}
            onClick={() => {
              if (pendingState) stateMutation.mutate(pendingState)
            }}
          >
            {pendingState?.command === 'archive' ? 'Архивировать' : 'Восстановить'}
          </Button>
          <Button
            variant="ghost"
            onClick={() => setPendingState(undefined)}
            disabled={stateMutation.isPending}
          >
            Отмена
          </Button>
        </div>
      </Dialog>
      <Link className="action-link management-back" to="/admin">
        К администрированию
      </Link>
    </div>
  )
}
