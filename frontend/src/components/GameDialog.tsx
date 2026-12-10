import { useEffect, useRef, type ReactNode } from 'react'

export function GameDialog({ titleId, onClose, className = '', children }: {
  titleId: string; onClose: () => void; className?: string; children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog
      ref={dialog} className={`game-dialog ${className}`} aria-labelledby={titleId}
      onCancel={event => { event.preventDefault(); onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      {children}
    </dialog>
  )
}
