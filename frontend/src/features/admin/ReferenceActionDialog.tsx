import { useRef } from 'react'
import { Button, Dialog } from '../../shared/ui'

export type ReferenceCommand = 'archive' | 'restore' | 'delete'
const labels = { archive: 'Архивировать', restore: 'Восстановить', delete: 'Удалить' } as const
const descriptions = {
  category: {
    archive: 'Сначала перенесите или архивируйте товары и подразделы этой категории.',
    restore: 'Категория снова станет доступна для использования.',
    delete:
      'Категория будет удалена без возможности восстановления. В ней не должно быть товаров и подразделов, включая архивные.',
  },
  brand: {
    archive: 'Сначала перенесите или архивируйте активные товары этого бренда.',
    restore: 'Бренд снова станет доступен в карточках товара.',
    delete:
      'Бренд будет удалён без возможности восстановления. У него не должно быть товаров, включая архивные.',
  },
}

export function ReferenceActionDialog({
  kind,
  pending,
  busy,
  onCancel,
  onConfirm,
}: {
  kind: 'brand' | 'category'
  pending: { item: { name: string }; command: ReferenceCommand } | undefined
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const command = pending?.command ?? 'archive'
  return (
    <Dialog
      open={Boolean(pending)}
      initialFocusRef={cancelRef}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel()
      }}
      title={`${labels[command]} ${kind === 'category' ? 'категорию' : 'бренд'} «${pending?.item.name ?? ''}»?`}
      description={descriptions[kind][command]}
    >
      <div className="management-dialog-actions">
        <Button ref={cancelRef} variant="secondary" onClick={onCancel} disabled={busy}>
          Отмена
        </Button>
        <Button
          variant={command === 'delete' ? 'danger' : 'primary'}
          loading={busy}
          onClick={onConfirm}
        >
          {labels[command]}
        </Button>
      </div>
    </Dialog>
  )
}
