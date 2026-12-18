import { X } from "lucide-react"
import { type ReactNode, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
export function Modal(props: { title: string; close: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    const previous = document.activeElement
    node?.showModal()
    return () => {
      node?.close()
      if (previous instanceof HTMLElement) previous.focus()
    }
  }, [])
  return createPortal(
    <dialog
      className={props.wide ? "wide" : ""}
      aria-label={props.title}
      ref={ref}
      onCancel={props.close}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) props.close()
      }}
    >
      <div className="modal-core">
        <div className="spread modal-title">
          <h2>{props.title}</h2>
          <button type="button" className="icon-btn" aria-label="关闭" onClick={props.close}>
            <X />
          </button>
        </div>
        {props.children}
      </div>
    </dialog>,
    document.body,
  )
}
