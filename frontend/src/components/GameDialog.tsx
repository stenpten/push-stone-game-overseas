import { useEffect, useRef, type ReactNode } from 'react'

export function GameDialog({ titleId, onClose, className = '', children }: {
  titleId: string; onClose: () => void; className?: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    if (typeof element?.showModal === 'function') {
      element.showModal()
      return () => element.close()
    }
    element?.setAttribute('open', '')
    element?.classList.add('dialog-fallback')
    element?.focus()
    return () => element?.removeAttribute('open')
  }, [])

  return (
    <dialog
      ref={dialog} role="dialog" tabIndex={-1} aria-modal="true"
      onKeyDown={event => { if (event.key === 'Escape' && event.currentTarget.classList.contains('dialog-fallback')) onClose() }}
      className={`game-dialog ${className}`} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      {children}
    </dialog>
  )
}
