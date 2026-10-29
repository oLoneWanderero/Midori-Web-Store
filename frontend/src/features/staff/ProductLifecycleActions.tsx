import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import {
  changeStaffProductStatus,
  deleteStaffProduct,
  staffProductQueryKey,
  staffProductsQueryKey,
} from '../../entities/product/staff'
import type { StaffProduct } from '../../entities/product/staff'
import { adminCategoriesKey, staffBrandsKey } from '../../entities/admin/catalog'
import { staffInventoryQueryKey } from '../../entities/inventory/staff'
import { cartQueryKey } from '../../entities/cart/model'
import { Button, Dialog } from '../../shared/ui'
import { staffProductError } from './product-form'
import './product-lifecycle.css'

type Props = {
  product: Pick<StaffProduct, 'id' | 'name' | 'status'>
  disabled?: boolean
  onError: (message: string | undefined) => void
  onRestored: (product: StaffProduct) => void
  onDeleted: () => void
}

export function ProductLifecycleActions({
  product,
  disabled,
  onError,
  onRestored,
  onDeleted,
}: Props) {
  const queryClient = useQueryClient()
  const [command, setCommand] = useState<'restore' | 'delete'>()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const mutation = useMutation({
    mutationFn: async (action: 'restore' | 'delete') => {
      if (action === 'restore') return changeStaffProductStatus(product.id, 'restore')
      await deleteStaffProduct(product.id)
      return null
    },
    onSuccess: (next) => {
      setCommand(undefined)
      onError(undefined)
      if (next) {
        queryClient.setQueryData(staffProductQueryKey(String(product.id)), next)
        onRestored(next)
      } else {
        queryClient.removeQueries({
          queryKey: staffProductQueryKey(String(product.id)),
          exact: true,
        })
        onDeleted()
      }
      for (const queryKey of [
        staffProductsQueryKey,
        staffBrandsKey,
        adminCategoriesKey,
        staffInventoryQueryKey,
        cartQueryKey,
        ['catalog'],
        ['products'],
      ])
        void queryClient.invalidateQueries({ queryKey })
    },
    onError: (error) => {
      setCommand(undefined)
      onError(staffProductError(error))
    },
  })
  const busy = disabled || mutation.isPending
  return (
    <>
      {product.status === 'ARCHIVED' && (
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            onError(undefined)
            setCommand('restore')
          }}
        >
          Восстановить
        </Button>
      )}
      <Button
        variant="danger"
        disabled={busy}
        aria-label={`Удалить товар «${product.name}»`}
        onClick={() => {
          onError(undefined)
          setCommand('delete')
        }}
      >
        Удалить
      </Button>
      <Dialog
        open={Boolean(command)}
        initialFocusRef={cancelRef}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) setCommand(undefined)
        }}
        title={
          command === 'delete' ? `Удалить «${product.name}»?` : `Восстановить «${product.name}»?`
        }
        description={
          command === 'delete'
            ? 'Карточка и изображения будут удалены без возможности восстановления. Удаление доступно только без заказов, складских операций, остатков и резервов.'
            : 'Товар вернётся в черновики. Проверьте карточку и опубликуйте её, когда она будет готова.'
        }
      >
        <div className="product-lifecycle-dialog-actions">
          <Button
            ref={cancelRef}
            variant="secondary"
            disabled={mutation.isPending}
            onClick={() => setCommand(undefined)}
          >
            Отмена
          </Button>
          <Button
            variant={command === 'delete' ? 'danger' : 'primary'}
            loading={mutation.isPending}
            onClick={() => {
              if (command) mutation.mutate(command)
            }}
          >
            {command === 'delete' ? 'Удалить товар' : 'Восстановить товар'}
          </Button>
        </div>
      </Dialog>
    </>
  )
}
