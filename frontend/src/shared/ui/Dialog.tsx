import { useEffect, useId, useRef } from 'react'
import type { KeyboardEvent, ReactNode, RefObject } from 'react'
import { Button } from './Button'

type DialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
  description?: string
  id?: string
  fallbackFocusRef?: RefObject<HTMLElement | null>
  initialFocusRef?: RefObject<HTMLElement | null>
}

let scrollLocks = 0
let originalOverflow = ''

function lockScroll() {
  if (scrollLocks === 0) {
    originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
  }
  scrollLocks += 1
  return () => {
    scrollLocks -= 1
    if (scrollLocks === 0) document.body.style.overflow = originalOverflow
  }
}

function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  id,
  fallbackFocusRef,
  initialFocusRef,
  variant,
}: DialogProps & { variant: 'dialog' | 'drawer' }) {
  const ref = useRef<HTMLDialogElement>(null)
  const labelId = useId()
  const descriptionId = useId()

  useEffect(() => {
    if (!open) return
    const dialog = ref.current
    if (!dialog) return
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const fallback = fallbackFocusRef?.current
    dialog.showModal()
    initialFocusRef?.current?.focus()
    const unlockScroll = lockScroll()
    return () => {
      dialog.close()
      unlockScroll()
      if (trigger?.isConnected && trigger.getClientRects().length > 0) trigger.focus()
      else if (fallback?.isConnected && fallback.getClientRects().length > 0) fallback.focus()
    }
  }, [open, fallbackFocusRef, initialFocusRef])

  function containFocus(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab') return
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [tabindex]',
      ),
    ).filter(
      (element) =>
        element.tabIndex >= 0 &&
        !element.matches(':disabled') &&
        element.getClientRects().length > 0,
    )
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last?.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first?.focus()
    }
  }

  return (
    <dialog
      ref={ref}
      id={id}
      className={`ui-modal ui-modal--${variant}`}
      aria-labelledby={labelId}
      aria-describedby={description ? descriptionId : undefined}
      onKeyDown={containFocus}
      onCancel={(event) => {
        event.preventDefault()
        onOpenChange(false)
      }}
      onClose={(event) => {
        if (!event.currentTarget.open && open) onOpenChange(false)
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onOpenChange(false)
      }}
    >
      <div className="ui-modal__panel">
        <div className="ui-modal__heading">
          <h2 id={labelId}>{title}</h2>
          <Button
            variant="ghost"
            className="ui-modal__close"
            aria-label="Закрыть"
            onClick={() => onOpenChange(false)}
          >
            <span aria-hidden="true">×</span>
          </Button>
        </div>
        {description && (
          <p id={descriptionId} className="ui-modal__description">
            {description}
          </p>
        )}
        {children}
      </div>
    </dialog>
  )
}

export function Dialog(props: DialogProps) {
  return <Modal {...props} variant="dialog" />
}
export function Drawer(props: DialogProps) {
  return <Modal {...props} variant="drawer" />
}
