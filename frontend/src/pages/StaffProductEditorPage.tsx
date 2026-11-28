import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import {
  arrangeStaffProductImages,
  changeStaffProductStatus,
  deleteStaffProductImage,
  saveStaffProduct,
  staffCatalogOptionsQuery,
  staffProductQuery,
  staffProductQueryKey,
  staffProductsQueryKey,
  uploadStaffProductImages,
} from '../entities/product/staff'
import type { StaffProduct } from '../entities/product/staff'
import {
  emptyStaffProductValues,
  staffProductError,
  staffProductFormSchema,
  staffProductImageError,
  staffProductInput,
  staffProductValues,
} from '../features/staff/product-form'
import type { StaffProductFormValues } from '../features/staff/product-form'
import { productPlaceholderUrl } from '../entities/product/image'
import { ProductLifecycleActions } from '../features/staff/ProductLifecycleActions'
import { ApiError } from '../shared/api'
import { countryName, countryOptions } from '../shared/lib/countries'
import {
  Breadcrumbs,
  Button,
  Dialog,
  ErrorState,
  Input,
  LoadingState,
  Select,
  Textarea,
} from '../shared/ui'
import './staff-product-editor.css'
import '../features/staff/product-status.css'

const unitLabels = { G: 'г', KG: 'кг', ML: 'мл', L: 'л', PCS: 'шт.' } as const
const statusLabels = { DRAFT: 'Черновик', PUBLISHED: 'Опубликован', ARCHIVED: 'В архиве' } as const

function ImagesEditor({
  product,
  update,
}: {
  product: StaffProduct
  update: (product: StaffProduct) => void
}) {
  const [files, setFiles] = useState<File[]>([])
  const [images, setImages] = useState(product.images)
  const [primary, setPrimary] = useState(
    product.images.find((image) => image.is_primary)?.id ?? product.images[0]?.id,
  )
  const [message, setMessage] = useState<string>()
  const [error, setError] = useState<string>()
  const archived = product.status === 'ARCHIVED'

  const acceptProduct = (next: StaffProduct, success: string) => {
    setImages(next.images)
    setPrimary(next.images.find((image) => image.is_primary)?.id ?? next.images[0]?.id)
    update(next)
    setError(undefined)
    setMessage(success)
  }

  const upload = useMutation({
    mutationFn: () => uploadStaffProductImages(product.id, files),
    onSuccess: (next) => {
      acceptProduct(next, 'Изображения загружены.')
      setFiles([])
    },
    onError: (error) =>
      setError(staffProductImageError(error, 'Не удалось загрузить изображения.')),
  })
  const arrange = useMutation({
    mutationFn: () =>
      arrangeStaffProductImages(
        product.id,
        images.map((image) => image.id),
        primary ?? 0,
      ),
    onSuccess: (next) => acceptProduct(next, 'Порядок изображений сохранён.'),
    onError: (error) =>
      setError(staffProductImageError(error, 'Не удалось сохранить порядок изображений.')),
  })
  const remove = useMutation({
    mutationFn: (imageId: number) => deleteStaffProductImage(product.id, imageId),
    onSuccess: (next) => acceptProduct(next, 'Изображение удалено.'),
    onError: (error) => setError(staffProductImageError(error, 'Не удалось удалить изображение.')),
  })
  const busy = upload.isPending || arrange.isPending || remove.isPending

  const move = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= images.length) return
    const next = [...images]
    const current = next[index]!
    next[index] = next[nextIndex]!
    next[nextIndex] = current
    setImages(next)
    setMessage(undefined)
  }

  return (
    <section
      className="staff-product-panel staff-product-images"
      aria-labelledby="staff-product-images-title"
    >
      <div className="staff-product-panel__heading">
        <div>
          <h2 id="staff-product-images-title">Изображения</h2>
          <p>
            {archived
              ? 'У архивного товара можно только удалять изображения.'
              : 'Первое основное изображение показывается в каталоге.'}
          </p>
        </div>
        <span>{images.length}</span>
      </div>
      {message && (
        <p className="staff-product-success" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="staff-product-error" role="alert">
          {error}
        </p>
      )}
      {images.length > 0 ? (
        <ol className="staff-product-image-list">
          {images.map((image, index) => (
            <li key={image.id}>
              <img
                src={image.url}
                alt=""
                width="96"
                height="96"
                onError={(event) => {
                  event.currentTarget.src = productPlaceholderUrl
                }}
              />
              <label>
                <input
                  type="radio"
                  name="primary-image"
                  disabled={busy || archived}
                  checked={primary === image.id}
                  onChange={() => setPrimary(image.id)}
                />{' '}
                Основное
              </label>
              <span>{image.alt || `Изображение ${index + 1}`}</span>
              <div>
                <Button
                  variant="ghost"
                  aria-label={`Поднять изображение ${index + 1}`}
                  disabled={busy || archived || index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Опустить изображение ${index + 1}`}
                  disabled={busy || archived || index === images.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Удалить изображение ${index + 1}`}
                  disabled={busy}
                  onClick={() => remove.mutate(image.id)}
                >
                  Удалить
                </Button>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <p className="staff-product-images__empty">
          Изображений пока нет. До загрузки используется общий заполнитель.
        </p>
      )}
      {!archived && images.length > 0 && (
        <Button
          variant="secondary"
          loading={arrange.isPending}
          disabled={busy || !primary}
          onClick={() => arrange.mutate()}
        >
          Сохранить порядок
        </Button>
      )}
      {!archived && (
        <div className="staff-product-upload">
          <label htmlFor="product-images">Добавить изображения</label>
          <input
            id="product-images"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            multiple
            disabled={busy}
            onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 8))}
          />
          <p>PNG, JPEG или WebP. Не более 8 файлов за раз.</p>
          <Button
            loading={upload.isPending}
            disabled={busy || files.length === 0}
            onClick={() => upload.mutate()}
          >
            Загрузить выбранные
          </Button>
        </div>
      )}
    </section>
  )
}

export function StaffProductEditorPage() {
  const { productId } = useParams()
  const editing = productId !== undefined
  const validId = !editing || /^[1-9]\d*$/.test(productId)
  const id = validId && editing ? productId : '0'
  const navigate = useNavigate()
  const location = useLocation()
  const queryClient = useQueryClient()
  const archiveSafeRef = useRef<HTMLButtonElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [notice, setNotice] = useState(
    new URLSearchParams(location.search).get('created') === '1'
      ? 'Товар создан. Проверьте карточку и опубликуйте её.'
      : undefined,
  )
  const [actionError, setActionError] = useState<string>()
  const [archiveOpen, setArchiveOpen] = useState(false)
  const product = useQuery({ ...staffProductQuery(id), enabled: editing && validId })
  const options = useQuery(staffCatalogOptionsQuery)
  const form = useForm<StaffProductFormValues>({
    resolver: zodResolver(staffProductFormSchema),
    defaultValues: emptyStaffProductValues,
  })

  useEffect(() => {
    if (product.data) form.reset(staffProductValues(product.data))
  }, [form, product.data])

  const updateProduct = (next: StaffProduct) => {
    queryClient.setQueryData(staffProductQueryKey(String(next.id)), next)
    void queryClient.invalidateQueries({ queryKey: staffProductsQueryKey, refetchType: 'none' })
  }
  const save = useMutation({
    mutationFn: async (values: StaffProductFormValues) => {
      let next = await saveStaffProduct(
        staffProductInput(values, product.data?.characteristics),
        product.data?.id,
      )
      if (!product.data && files.length > 0) next = await uploadStaffProductImages(next.id, files)
      return next
    },
    onSuccess: (next) => {
      updateProduct(next)
      form.reset(staffProductValues(next))
      setFiles([])
      setActionError(undefined)
      setNotice(
        product.data
          ? 'Изменения сохранены.'
          : 'Товар создан. Проверьте карточку и опубликуйте её.',
      )
      if (!product.data) navigate(`/staff/products/${next.id}?created=1`, { replace: true })
    },
    onError: (error) => setActionError(staffProductError(error)),
  })
  const status = useMutation({
    mutationFn: (command: 'publish' | 'archive') =>
      changeStaffProductStatus(product.data!.id, command),
    onSuccess: (next) => {
      updateProduct(next)
      setArchiveOpen(false)
      setActionError(undefined)
      setNotice(
        next.status === 'PUBLISHED'
          ? 'Товар опубликован и доступен в каталоге.'
          : 'Товар перенесён в архив.',
      )
    },
    onError: (error) => setActionError(staffProductError(error)),
  })

  if (!validId || (product.error instanceof ApiError && product.error.status === 404))
    return (
      <div className="container container--narrow message-page">
        <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
        <h1>Товар не найден</h1>
        <p className="intro">Он не существует или недоступен.</p>
        <Link className="action-link" to="/staff/products">
          К ассортименту
        </Link>
      </div>
    )
  if (options.isPending || (editing && product.isPending))
    return (
      <div className="container staff-product-editor">
        <LoadingState label="Загружаем карточку товара…" />
      </div>
    )
  if (!options.data || (editing && !product.data))
    return (
      <div className="container container--narrow message-page">
        <ErrorState
          title="Не удалось загрузить карточку"
          description="Проверьте соединение и попробуйте ещё раз."
          onRetry={() => {
            void options.refetch()
            if (editing) void product.refetch()
          }}
          retrying={options.isFetching || product.isFetching}
        />
      </div>
    )

  const current = product.data
  const busy = save.isPending || status.isPending
  return (
    <div className="container staff-product-editor">
      <Breadcrumbs
        items={[
          { label: 'Главная', to: '/' },
          { label: 'Ассортимент', to: '/staff/products' },
          { label: current ? current.name : 'Новый товар' },
        ]}
      />
      <header className="staff-product-editor__heading">
        <div>
          <p className="eyebrow">РАБОЧИЙ РАЗДЕЛ</p>
          <h1>{current ? current.name : 'Новый товар'}</h1>
          <p>
            {current
              ? `Одна карточка · одна учётная SKU · ${statusLabels[current.status]}`
              : 'Создайте карточку товара. Артикул и адрес назначаются автоматически.'}
          </p>
        </div>
        {current && (
          <div
            className={`staff-product-status staff-product-status--${current.status.toLowerCase()}`}
          >
            <span>Состояние</span>
            <strong>{statusLabels[current.status]}</strong>
          </div>
        )}
      </header>
      {current && (
        <dl className="staff-product-identifiers">
          <div>
            <dt>Артикул</dt>
            <dd>{current.sku.sku}</dd>
          </div>
          <div>
            <dt>Адрес товара</dt>
            <dd>
              {current.status === 'PUBLISHED' ? (
                <Link to={`/products/${current.id}`}>/products/{current.id}</Link>
              ) : (
                `/products/${current.id}`
              )}
            </dd>
          </div>
        </dl>
      )}
      {notice && (
        <p className="staff-product-success" role="status">
          {notice}
        </p>
      )}
      {actionError && (
        <p className="staff-product-error" role="alert">
          {actionError}
        </p>
      )}

      <form
        className="staff-product-form"
        onSubmit={form.handleSubmit((values) => {
          setNotice(undefined)
          setActionError(undefined)
          save.mutate(values)
        })}
        noValidate
      >
        <section className="staff-product-panel" aria-labelledby="product-main-title">
          <h2 id="product-main-title">Карточка товара</h2>
          <div className="staff-product-form__grid">
            <div className="staff-product-form__name">
              <Input
                label="Название"
                autoComplete="off"
                error={form.formState.errors.name?.message}
                {...form.register('name')}
              />
            </div>
            <Select
              label="Категория"
              error={form.formState.errors.category_id?.message}
              {...form.register('category_id')}
            >
              <option value="">Выберите категорию</option>
              {options.data.categories.map((item) => (
                <option key={item.id} value={item.id} disabled={!item.is_active}>
                  {item.name}
                  {item.is_active ? '' : ' — неактивна'}
                </option>
              ))}
            </Select>
            <Select
              label="Бренд"
              error={form.formState.errors.brand_id?.message}
              {...form.register('brand_id')}
            >
              <option value="">Выберите бренд</option>
              {options.data.brands.map((item) => (
                <option key={item.id} value={item.id} disabled={!item.is_active}>
                  {item.name}
                  {item.is_active ? '' : ' — неактивен'}
                </option>
              ))}
            </Select>
            <Select
              label="Страна происхождения"
              error={form.formState.errors.country_of_origin?.message}
              {...form.register('country_of_origin')}
            >
              <option value="">Выберите страну</option>
              {current &&
                !countryOptions.some((item) => item.value === current.country_of_origin) && (
                  <option value={current.country_of_origin}>
                    {countryName(current.country_of_origin)}
                  </option>
                )}
              {countryOptions.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
            <Input
              label="Производитель"
              error={form.formState.errors.manufacturer?.message}
              {...form.register('manufacturer')}
            />
          </div>
          <Textarea
            label="Описание"
            rows={5}
            error={form.formState.errors.description?.message}
            {...form.register('description')}
          />
          <Textarea
            label="Состав и материалы"
            rows={4}
            error={form.formState.errors.ingredients?.message}
            {...form.register('ingredients')}
          />
        </section>

        <section className="staff-product-panel" aria-labelledby="product-sku-title">
          <div className="staff-product-panel__heading">
            <div>
              <h2 id="product-sku-title">Учётная SKU</h2>
              <p>У товара используется один артикул без вариантов.</p>
            </div>
          </div>
          <div className="staff-product-form__sku">
            <Input
              label="Количество в упаковке"
              inputMode="decimal"
              error={form.formState.errors.net_quantity?.message}
              {...form.register('net_quantity')}
            />
            <Select
              label="Единица"
              error={form.formState.errors.net_unit?.message}
              {...form.register('net_unit')}
            >
              {Object.entries(unitLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
            <Input
              label="Цена, ₽"
              inputMode="decimal"
              error={form.formState.errors.price?.message}
              {...form.register('price')}
            />
          </div>
        </section>

        {!current && (
          <section className="staff-product-panel staff-product-create-images">
            <h2>Первое изображение</h2>
            <label htmlFor="new-product-images">Файлы товара</label>
            <input
              id="new-product-images"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              onChange={(event) => setFiles(Array.from(event.target.files ?? []).slice(0, 8))}
            />
            <p>Можно пропустить и добавить изображения после создания.</p>
          </section>
        )}
        <div className="staff-product-form__actions">
          <Button type="submit" loading={save.isPending} disabled={busy}>
            {current ? 'Сохранить изменения' : 'Создать товар'}
          </Button>
          <Link className="ui-button ui-button--secondary" to="/staff/products">
            Вернуться к ассортименту
          </Link>
        </div>
      </form>

      {current && (
        <ImagesEditor
          key={current.id}
          product={current}
          update={(next) => {
            updateProduct(next)
            form.reset(staffProductValues(next))
          }}
        />
      )}
      {current && (
        <section
          className="staff-product-panel staff-product-publication"
          aria-labelledby="product-publication-title"
        >
          <div className="staff-product-publication__summary">
            <h2 id="product-publication-title">
              {current.status === 'ARCHIVED' ? 'Архив' : 'Публикация'}
            </h2>
            <p>
              {current.status === 'ARCHIVED'
                ? 'Восстановите товар в черновики, чтобы отредактировать и опубликовать карточку.'
                : current.status === 'DRAFT'
                  ? 'Можно опубликовать заполненную карточку. Без изображения будет показана общая заглушка.'
                  : 'Опубликованный товар доступен покупателям в каталоге.'}
            </p>
          </div>
          <div className="staff-product-publication__actions">
            {current.status === 'DRAFT' && (
              <Button
                loading={status.isPending}
                disabled={busy || form.formState.isDirty}
                onClick={() => status.mutate('publish')}
              >
                Опубликовать
              </Button>
            )}
            {current.status !== 'ARCHIVED' && (
              <Button variant="secondary" disabled={busy} onClick={() => setArchiveOpen(true)}>
                Перенести в архив
              </Button>
            )}
            <ProductLifecycleActions
              product={current}
              disabled={busy}
              onError={(error) => {
                setNotice(undefined)
                setActionError(error)
              }}
              onRestored={() => setNotice('Товар восстановлен в черновики.')}
              onDeleted={() => {
                void navigate('/staff/products', { replace: true })
              }}
            />
          </div>
        </section>
      )}

      <Dialog
        open={archiveOpen}
        onOpenChange={(open) => {
          if (!status.isPending) setArchiveOpen(open)
        }}
        initialFocusRef={archiveSafeRef}
        title={`Перенести «${current?.name ?? ''}» в архив?`}
        description="Товар исчезнет из каталога. История заказов и учетные данные сохранятся."
      >
        <div className="staff-product-dialog-actions">
          <Button
            ref={archiveSafeRef}
            variant="secondary"
            disabled={status.isPending}
            onClick={() => setArchiveOpen(false)}
          >
            Оставить товар
          </Button>
          <Button
            className="staff-product-danger"
            loading={status.isPending}
            onClick={() => status.mutate('archive')}
          >
            Перенести в архив
          </Button>
        </div>
      </Dialog>
    </div>
  )
}
